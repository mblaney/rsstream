import crypto from "crypto"
import {createWriteStream} from "fs"
import fs from "fs/promises"
import {once} from "events"
import path from "path"
import fetch from "node-fetch"
import sharp from "sharp"
import {jsonFile, readJsonFile} from "./jsonFile.js"

// The server has one core, so media is processed one at a time.
sharp.concurrency(1)

// Bytes per chunk, which base64 makes 200KB, well under holster's message
// size limit.
const CHUNK_BYTES = 150 * 1024
const MAX_BYTES = {image: 20 * 1024 * 1024, audioVideo: 300 * 1024 * 1024}
// A download is stopped after this long without receiving any data.
const IDLE_TIMEOUT = 60000
// Audio and video are stored at this many bytes a second, so that holster can
// free memory as fast as their chunks arrive.
const AUDIO_VIDEO_RATE = 3 * 1024 * 1024
// Minutes to wait before each retry.
const RETRY_DELAYS = [5, 10, 20, 40, 120].map(minutes => minutes * 60000)

const mediaTag = /<(\/?)(picture|audio|video|source|img)\b[^>]*>/gi
const srcsetAttr = /\ssrcset\s*=\s*(["']).*?\1/gi
const httpUrl = /^https?:\/\//i

// Maps the ids that have been stored, or have failed, to when that happened.
const stored = new Map()
// Maps each item's key to the media ids it uses, and each id to how many
// items use it. Media is deleted once no items use it.
const items = new Map()
const refs = new Map()
// Ids waiting to be processed, in the order they were queued, with images
// kept apart so they don't wait behind long downloads. Each stays until it's
// processed, so that it isn't queued again in the meantime.
const queues = {image: new Map(), audioVideo: new Map()}
// Ids waiting to be retried, with their address, type and how many attempts
// each has had.
const retries = new Map()
let processing = false

// Saves the queues, stored ids and items to file, and downloads are kept next
// to it. Both are set in startMedia.
let save = () => Promise.resolve()
let downloads = null

class PermanentError extends Error {}

export function mediaId(src) {
  return crypto.createHash("sha256").update(src).digest("base64url")
}

// Points an item's media at media ids instead of their addresses, and returns
// the addresses to fetch keyed by id, with whether each is an image or audio
// and video. Sources inside a picture are removed, so its img is used.
export function rewriteMedia(data) {
  const sources = new Map()
  // Replaces an attribute that has an address with a media id.
  const rewrite = (tag, attr, idAttr, type) => {
    const pattern = new RegExp(`\\s${attr}\\s*=\\s*(["'])(.*?)\\1`, "i")
    const match = tag.match(pattern)
    if (!match) return tag

    const src = match[2].replace(/&amp;/g, "&")
    if (!httpUrl.test(src)) return tag

    const id = mediaId(src)
    sources.set(id, {src, type})
    return tag.replace(pattern, ` ${idAttr}="${id}"`)
  }

  let parent = null
  data.content = data.content.replace(mediaTag, (tag, close, name) => {
    name = name.toLowerCase()
    if (close) {
      if (name === parent) parent = null
      return tag
    }

    if (name === "picture") {
      parent = name
      return tag
    }
    if (name === "img") {
      return rewrite(
        tag.replace(srcsetAttr, ""),
        "src",
        "data-media-id",
        "image",
      )
    }
    if (name === "source") {
      if (parent === "picture") return ""
      if (!parent) return tag

      return rewrite(tag, "src", "data-media-id", "audioVideo")
    }

    // An audio or video element.
    parent = name
    tag = rewrite(tag, "src", "data-media-id", "audioVideo")
    return rewrite(tag, "poster", "data-poster-id", "image")
  })

  const enclosure = data.enclosure
  if (enclosure?.photo) {
    const photo = {}
    for (const [src, alt] of Object.entries(enclosure.photo)) {
      if (!httpUrl.test(src)) continue

      photo[mediaId(src)] = alt
      sources.set(mediaId(src), {src, type: "image"})
    }
    enclosure.photo = photo
  }
  for (const kind of ["audio", "video"]) {
    if (!enclosure?.[kind]) continue

    const ids = {}
    for (const src of Object.keys(enclosure[kind])) {
      if (!httpUrl.test(src)) continue

      ids[mediaId(src)] = true
      sources.set(mediaId(src), {src, type: "audioVideo"})
    }
    enclosure[kind] = ids
  }
  return sources
}

function addRefs(ids) {
  for (const id of ids) refs.set(id, (refs.get(id) ?? 0) + 1)
}

// Returns the ids that no items use any more.
function removeRefs(ids) {
  const unused = []
  for (const id of ids) {
    const count = (refs.get(id) ?? 0) - 1
    if (count > 0) {
      refs.set(id, count)
    } else {
      refs.delete(id)
      unused.push(id)
    }
  }
  return unused
}

function queued(id) {
  return queues.image.has(id) || queues.audioVideo.has(id) || retries.has(id)
}

// Records the media an item uses, given as sources from rewriteMedia, and
// queues the media that isn't stored yet. Media the item no longer uses is
// released. The queues are saved so that they survive a restart.
export async function queueMedia(user, itemKey, sources) {
  const ids = [...sources.keys()]
  const previous = items.get(itemKey) ?? []
  if (ids.length === 0 && previous.length === 0) return

  if (ids.length > 0) items.set(itemKey, ids)
  else items.delete(itemKey)
  addRefs(ids)
  const unused = removeRefs(previous)

  for (const [id, {src, type}] of sources) {
    if (stored.has(id) || queued(id)) continue

    queues[type].set(id, src)
  }
  processQueue(user)
  await deleteMedia(user, unused)
}

// Releases the media used by an item that's been removed.
export async function releaseMedia(user, itemKey) {
  const ids = items.get(itemKey)
  if (!ids) return

  items.delete(itemKey)
  await deleteMedia(user, removeRefs(ids))
}

// Deletes media that no items use. It's forgotten here first, so that a
// failed delete leaves unused data in holster rather than an item without its
// media.
async function deleteMedia(user, ids) {
  const remove = []
  for (const id of ids) {
    queues.image.delete(id)
    queues.audioVideo.delete(id)
    retries.delete(id)
    if (stored.delete(id)) remove.push(id)
  }
  await save()

  for (const id of remove) {
    await user.get("media").next(id).put(null)
  }
}

// Loads the queues, stored ids and items from file, and carries on with the
// queues.
export async function startMedia(user, file) {
  save = jsonFile(file, saved)
  downloads = path.join(path.dirname(file), ".media-downloads")
  await fs.rm(downloads, {recursive: true, force: true})
  await fs.mkdir(downloads, {recursive: true})
  const data = await readJsonFile(file)
  for (const [id, time] of Object.entries(data?.stored ?? {})) {
    stored.set(id, time)
  }
  for (const [id, src] of Object.entries(data?.queue ?? {})) {
    queues.image.set(id, src)
  }
  for (const [id, src] of Object.entries(data?.audioVideo ?? {})) {
    queues.audioVideo.set(id, src)
  }
  for (const [key, ids] of Object.entries(data?.items ?? {})) {
    items.set(key, ids)
    addRefs(ids)
  }
  const pending = queues.image.size + queues.audioVideo.size
  console.log(
    `[MEDIA] ${stored.size} stored, ${pending} queued, ${items.size} items`,
  )
  processQueue(user)
}

// What's saved: the queues, including media waiting to be retried, the stored
// ids and the media each item uses.
function saved() {
  const pending = {
    image: Object.fromEntries(queues.image),
    audioVideo: Object.fromEntries(queues.audioVideo),
  }
  for (const [id, retry] of retries) pending[retry.type][id] = retry.src
  return {
    queue: pending.image,
    audioVideo: pending.audioVideo,
    stored: Object.fromEntries(stored),
    items: Object.fromEntries(items),
  }
}

// Returns the next media to process, images first.
function nextMedia() {
  for (const type of ["image", "audioVideo"]) {
    const [next] = queues[type]
    if (next) return {id: next[0], src: next[1], type}
  }
  return null
}

async function processQueue(user) {
  if (processing) return

  processing = true
  try {
    let next
    while ((next = nextMedia())) {
      const {id, src, type} = next
      await processMedia(user, id, src, type).catch(err => {
        queues[type].delete(id)
        console.log(`[MEDIA] Error processing ${src}:`, err)
      })
    }
  } finally {
    processing = false
  }
}

async function processMedia(user, id, src, type) {
  const file = path.join(downloads, id)
  try {
    const download = await fetchMedia(src, type, file)
    const meta =
      type === "image"
        ? await storeImage(user, id, file)
        : await storeFile(user, id, file, download)
    const kb = Math.round(meta.size / 1024)
    console.log(`[MEDIA] Stored ${src} (${kb}KB)`)
    await done(user, id, type)
  } catch (err) {
    const attempts = retries.get(id)?.attempts ?? 0
    if (err instanceof PermanentError || attempts >= RETRY_DELAYS.length) {
      console.log(`[MEDIA] Failed ${src}: ${err.message}`)
      await user.get("media").next(id).next("meta").put({failed: true})
      await done(user, id, type)
      return
    }

    queues[type].delete(id)
    retries.set(id, {src, type, attempts: attempts + 1})
    setTimeout(() => {
      // Not retried when no items use it any more.
      if (!retries.has(id)) return

      queues[type].set(id, src)
      processQueue(user)
    }, RETRY_DELAYS[attempts])
    await save()
  } finally {
    await fs.rm(file, {force: true})
  }
}

async function done(user, id, type) {
  queues[type].delete(id)
  retries.delete(id)
  stored.set(id, Date.now())
  // The items using it may have been removed while it was processed.
  if (refs.has(id)) await save()
  else await deleteMedia(user, [id])
}

// Downloads media to file, without keeping it in memory, and returns its type
// and size. Network errors, server errors and rate limits are retried,
// anything else isn't.
async function fetchMedia(src, type, file) {
  const controller = new AbortController()
  let timer = null
  const waiting = () => {
    clearTimeout(timer)
    timer = setTimeout(() => controller.abort(), IDLE_TIMEOUT)
  }

  waiting()
  let out = null
  try {
    const res = await fetch(src, {signal: controller.signal})
    if (!res.ok) {
      const message = `status ${res.status}`
      if (res.status >= 500 || res.status === 429) throw new Error(message)
      throw new PermanentError(message)
    }
    const max = MAX_BYTES[type]
    if (Number(res.headers.get("content-length")) > max) {
      throw new PermanentError("too large")
    }

    let size = 0
    out = createWriteStream(file)
    for await (const chunk of res.body) {
      waiting()
      size += chunk.length
      if (size > max) throw new PermanentError("too large")
      if (!out.write(chunk)) await once(out, "drain")
    }
    out.end()
    await once(out, "finish")
    const mimeType = res.headers.get("content-type")?.split(";")[0].trim()
    return {mimeType: mimeType || "application/octet-stream", size}
  } catch (err) {
    out?.destroy()
    throw err
  } finally {
    clearTimeout(timer)
  }
}

// Writes data to media/<id>/chunks/<idx> and then media/<id>/meta, the layout
// haza uses. meta is written last so that it marks the media complete.
// readChunk returns the bytes for an index, and rate limits the bytes stored
// a second when it's given.
async function storeChunks(user, id, size, readChunk, meta, rate) {
  const chunkCount = Math.max(1, Math.ceil(size / CHUNK_BYTES))
  const start = Date.now()
  for (let idx = 0; idx < chunkCount; idx++) {
    const data = (await readChunk(idx)).toString("base64")
    await user.get("media").next(id).next("chunks").next(idx).put({data})
    if (!rate) continue

    const wait = start + ((idx + 1) * CHUNK_BYTES * 1000) / rate - Date.now()
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait))
  }
  meta = {...meta, size, chunkCount}
  await user.get("media").next(id).next("meta").put(meta)
  return meta
}

// Resizes an image to fit within 800px as WebP and stores it, including its
// size so a placeholder can match it.
async function storeImage(user, id, file) {
  let image
  try {
    image = await sharp(file, {animated: false})
      .rotate()
      .resize({
        width: 800,
        height: 800,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({quality: 75})
      .toBuffer({resolveWithObject: true})
  } catch (err) {
    throw new PermanentError(err.message)
  }

  const {data, info} = image
  const readChunk = idx =>
    data.subarray(idx * CHUNK_BYTES, (idx + 1) * CHUNK_BYTES)
  const meta = {mimeType: "image/webp", width: info.width, height: info.height}
  return storeChunks(user, id, data.length, readChunk, meta)
}

// Stores audio or video as it was downloaded, reading one chunk at a time.
async function storeFile(user, id, file, {mimeType, size}) {
  const handle = await fs.open(file)
  try {
    const readChunk = async idx => {
      const buffer = Buffer.alloc(
        Math.min(CHUNK_BYTES, size - idx * CHUNK_BYTES),
      )
      await handle.read(buffer, 0, buffer.length, idx * CHUNK_BYTES)
      return buffer
    }
    const meta = {mimeType}
    return await storeChunks(user, id, size, readChunk, meta, AUDIO_VIDEO_RATE)
  } finally {
    await handle.close()
  }
}
