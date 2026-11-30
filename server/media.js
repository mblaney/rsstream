import crypto from "crypto"
import fs from "fs/promises"
import fetch from "node-fetch"
import sharp from "sharp"

// The server has one core, so images are processed one at a time.
sharp.concurrency(1)

// Base64 characters per chunk, well under holster's message size limit.
const CHUNK_SIZE = 200 * 1024
const MAX_BYTES = 20 * 1024 * 1024
const FETCH_TIMEOUT = 30000
// Minutes to wait before each retry.
const RETRY_DELAYS = [5, 10, 20, 40, 120].map(minutes => minutes * 60000)

const imgTag = /<img\b[^>]*>/gi
const srcAttr = /\ssrc\s*=\s*(["'])(.*?)\1/i
const srcsetAttr = /\ssrcset\s*=\s*(["']).*?\1/gi
const httpUrl = /^https?:\/\//i

// Maps the ids that have been stored, or have failed, to when that happened.
const stored = new Map()
// Maps each item's key to the media ids it uses, and each id to how many
// items use it. Media is deleted once no items use it.
const items = new Map()
const refs = new Map()
// Ids waiting to be processed, in the order they were queued. Each stays
// until it's processed, so that it isn't queued again in the meantime.
const queue = new Map()
// Ids waiting to be retried, with their address and how many attempts each
// has had.
const retries = new Map()
let processing = false

// The queue, stored ids and items are saved to this file, set in startMedia.
let mediaFile = null
// The save in progress, and the one waiting to start after it.
let writing = null
let nextWrite = null

class PermanentError extends Error {}

export function mediaId(src) {
  return crypto.createHash("sha256").update(src).digest("base64url")
}

// Points an item's images at media ids instead of their addresses, and
// returns the addresses to fetch keyed by id.
export function rewriteImages(data) {
  const sources = new Map()
  const id = src => {
    const key = mediaId(src)
    sources.set(key, src)
    return key
  }

  data.content = data.content.replace(imgTag, tag => {
    const match = tag.match(srcAttr)
    if (!match) return tag

    const src = match[2].replace(/&amp;/g, "&")
    if (!httpUrl.test(src)) return tag

    return tag
      .replace(srcsetAttr, "")
      .replace(srcAttr, ` data-media-id="${id(src)}"`)
  })

  if (data.enclosure?.photo) {
    const photo = {}
    for (const [src, alt] of Object.entries(data.enclosure.photo)) {
      if (httpUrl.test(src)) photo[id(src)] = alt
    }
    data.enclosure.photo = photo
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

// Records the media an item uses, given as sources from rewriteImages, and
// queues the images that aren't stored yet. Media the item no longer uses is
// released. The queue is saved so that it survives a restart.
export async function queueMedia(user, itemKey, sources) {
  const ids = [...sources.keys()]
  const previous = items.get(itemKey) ?? []
  if (ids.length === 0 && previous.length === 0) return

  if (ids.length > 0) items.set(itemKey, ids)
  else items.delete(itemKey)
  addRefs(ids)
  const unused = removeRefs(previous)

  for (const [id, src] of sources) {
    if (stored.has(id) || queue.has(id) || retries.has(id)) continue

    queue.set(id, src)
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
// images.
async function deleteMedia(user, ids) {
  const remove = []
  for (const id of ids) {
    queue.delete(id)
    retries.delete(id)
    if (stored.delete(id)) remove.push(id)
  }
  await save()

  for (const id of remove) {
    await user.get("media").next(id).put(null)
  }
}

// Loads the queue, stored ids and items from file, and carries on with the
// queue.
export async function startMedia(user, file) {
  mediaFile = file
  try {
    const data = JSON.parse(await fs.readFile(file, "utf8"))
    for (const [id, time] of Object.entries(data.stored ?? {})) {
      stored.set(id, time)
    }
    for (const [id, src] of Object.entries(data.queue ?? {})) {
      queue.set(id, src)
    }
    for (const [key, ids] of Object.entries(data.items ?? {})) {
      items.set(key, ids)
      addRefs(ids)
    }
  } catch (err) {
    if (err.code !== "ENOENT") {
      console.log(`[MEDIA] Error loading ${file}:`, err.message)
    }
  }
  console.log(
    `[MEDIA] ${stored.size} stored, ${queue.size} queued, ${items.size} items`,
  )
  processQueue(user)
}

// Saves the queue, including images waiting to be retried, and the stored
// ids. Changes made during a save are written together once it's done.
function save() {
  if (!mediaFile) return Promise.resolve()
  if (nextWrite) return nextWrite
  if (!writing) {
    writing = write().finally(() => (writing = null))
    return writing
  }

  nextWrite = writing
    .catch(() => {})
    .then(() => {
      nextWrite = null
      return save()
    })
  return nextWrite
}

// Writes to a temporary file first, so that a crash can't leave a partly
// written file.
async function write() {
  const pending = Object.fromEntries(queue)
  for (const [id, retry] of retries) pending[id] = retry.src
  const data = {
    queue: pending,
    stored: Object.fromEntries(stored),
    items: Object.fromEntries(items),
  }
  const tmp = `${mediaFile}.tmp`
  await fs.writeFile(tmp, JSON.stringify(data))
  await fs.rename(tmp, mediaFile)
}

async function processQueue(user) {
  if (processing) return

  processing = true
  try {
    for (const [id, src] of queue) {
      await processImage(user, id, src).catch(err => {
        queue.delete(id)
        console.log(`[MEDIA] Error processing ${src}:`, err)
      })
    }
  } finally {
    processing = false
  }
}

async function processImage(user, id, src) {
  try {
    const data = await fetchImage(src)
    await storeImage(user, id, data)
    console.log(`[MEDIA] Stored ${src} (${Math.round(data.length / 1024)}KB)`)
    await done(user, id)
  } catch (err) {
    const attempts = retries.get(id)?.attempts ?? 0
    if (err instanceof PermanentError || attempts >= RETRY_DELAYS.length) {
      console.log(`[MEDIA] Failed ${src}: ${err.message}`)
      await user.get("media").next(id).next("meta").put({failed: true})
      await done(user, id)
      return
    }

    queue.delete(id)
    retries.set(id, {src, attempts: attempts + 1})
    setTimeout(() => {
      // Not retried when no items use it any more.
      if (!retries.has(id)) return

      queue.set(id, src)
      processQueue(user)
    }, RETRY_DELAYS[attempts])
    await save()
  }
}

async function done(user, id) {
  queue.delete(id)
  retries.delete(id)
  stored.set(id, Date.now())
  // The items using it may have been removed while it was processed.
  if (refs.has(id)) await save()
  else await deleteMedia(user, [id])
}

// Fetches an image and resizes it to fit within 800px as WebP. Network errors,
// server errors and rate limits are retried, anything else isn't.
async function fetchImage(src) {
  const res = await fetch(src, {signal: AbortSignal.timeout(FETCH_TIMEOUT)})
  if (!res.ok) {
    const message = `status ${res.status}`
    if (res.status >= 500 || res.status === 429) throw new Error(message)
    throw new PermanentError(message)
  }
  if (Number(res.headers.get("content-length")) > MAX_BYTES) {
    throw new PermanentError("too large")
  }

  const buffer = Buffer.from(await res.arrayBuffer())
  if (buffer.length > MAX_BYTES) throw new PermanentError("too large")

  try {
    return await sharp(buffer, {animated: false})
      .rotate()
      .resize({
        width: 800,
        height: 800,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({quality: 75})
      .toBuffer()
  } catch (err) {
    throw new PermanentError(err.message)
  }
}

// Stores an image as media/<id>/chunks/<idx> and then media/<id>/meta, the
// layout haza uses. meta is written last so that it marks the image complete.
async function storeImage(user, id, data) {
  const base64 = data.toString("base64")
  const chunkCount = Math.max(1, Math.ceil(base64.length / CHUNK_SIZE))
  for (let idx = 0; idx < chunkCount; idx++) {
    const chunk = base64.slice(idx * CHUNK_SIZE, (idx + 1) * CHUNK_SIZE)
    await user.get("media").next(id).next("chunks").next(idx).put({data: chunk})
  }
  const meta = {mimeType: "image/webp", size: data.length, chunkCount}
  await user.get("media").next(id).next("meta").put(meta)
}
