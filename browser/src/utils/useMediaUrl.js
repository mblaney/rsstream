import {useEffect, useState} from "react"
import SEA from "@mblaney/holster/src/sea.js"
import {chunkData, copyMedia, mediaCopyId} from "./userData.js"

// Shared by every image showing the same media id, so it's only read and
// decoded once while any of them are mounted. Each entry counts its users
// and is released once there are none.
const cache = new Map()

function base64ToBytes(base64) {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function update(entry, state) {
  Object.assign(entry, state)
  for (const listener of entry.listeners) listener()
}

// The size is known from meta, before the data has arrived.
function sized(entry, meta) {
  if (entry.width || !meta?.width || !meta?.height) return

  update(entry, {width: meta.width, height: meta.height})
}

function ready(entry, parts, meta) {
  if (entry.status === "ready" || entry.refCount === 0) return

  entry.stop()
  const blob = new Blob(parts.map(base64ToBytes), {type: meta.mimeType})
  update(entry, {
    status: "ready",
    url: URL.createObjectURL(blob),
    width: meta.width ?? entry.width,
    height: meta.height ?? entry.height,
  })
}

// Copies the host's media for a bookmark that doesn't have its own copy yet.
async function keepCopy(user, host, dataKey, id) {
  const copyId = await mediaCopyId(dataKey, id)
  const copy = await user.get("public").next("media").next(copyId).next("meta")
  if (!copy?.ct) await copyMedia(user, host, dataKey, id)
}

// Reads each of the host's chunks for media, in parallel, setting the percent
// read as they arrive. Returns their data, which is undefined for any that
// are missing.
async function readChunks(user, host, id, meta, entry) {
  let read = 0
  return Promise.all(
    Array.from({length: meta.chunkCount}, async (_, idx) => {
      const chunk = await user
        .get([host, "media"])
        .next(id)
        .next("chunks")
        .next(idx)
      const percent = Math.floor((++read * 100) / meta.chunkCount)
      if (percent !== entry.percent) update(entry, {percent})
      return chunk?.data
    }),
  )
}

// Reads the host's media once its meta says it's stored. Media that isn't
// stored yet is listened for, since the server writes meta once it's stored,
// or failed. Meta without a mimeType has been deleted, and media with a chunk
// that can't be read has failed. fallback is called when the host's media
// can't be used, for a bookmark to use its own copy.
function listenToHost(user, host, id, dataKey, entry, fallback) {
  const handler = async meta => {
    if (entry.status === "ready" || entry.reading) return

    if (!meta?.mimeType) {
      if (meta) update(entry, {status: "failed"})
      fallback?.()
      return
    }

    sized(entry, meta)
    entry.reading = true
    const parts = await readChunks(user, host, id, meta, entry)
    entry.reading = false
    if (parts.includes(undefined)) {
      update(entry, {status: "failed"})
      fallback?.()
      return
    }

    if (dataKey && !entry.kept) {
      entry.kept = true
      keepCopy(user, host, dataKey, id).catch(console.error)
    }
    ready(entry, parts, meta)
  }
  const meta = () => user.get([host, "media"]).next(id).next("meta")
  meta().on(handler, true)
  return () => meta().off(handler)
}

// Listens for a bookmark's own copy of the media.
function listenToCopy(user, copyId, dataKey, entry) {
  const handler = async enc => {
    if (!enc?.ct || entry.status === "ready") return

    const meta = await SEA.decrypt(enc, dataKey)
    if (!meta?.mimeType) return

    sized(entry, meta)
    const chunks = await user
      .get("public")
      .next("media")
      .next(copyId)
      .next("chunks")
    const parts = []
    for (const chunk of chunkData(chunks)) {
      parts.push(await SEA.decrypt(chunk, dataKey))
    }
    if (parts.length !== meta.chunkCount || parts.includes(null)) return

    ready(entry, parts, meta)
  }
  const meta = () => user.get("public").next("media").next(copyId).next("meta")
  meta().on(handler, true)
  return () => meta().off(handler)
}

function acquire(user, host, id, dataKey) {
  let entry = cache.get(id)
  if (entry) {
    entry.refCount++
    return entry
  }

  entry = {status: "loading", url: null, refCount: 1, listeners: new Set()}
  const stops = []
  entry.stop = () => {
    for (const stop of stops) stop()
    stops.length = 0
  }
  // A bookmark uses the host's media while it's there, and its own copy only
  // when it isn't.
  let copying = false
  const fallback = () => {
    if (!dataKey || copying) return

    copying = true
    mediaCopyId(dataKey, id).then(copyId => {
      if (entry.status !== "ready" && entry.refCount > 0) {
        stops.push(listenToCopy(user, copyId, dataKey, entry))
      }
    })
  }
  stops.push(listenToHost(user, host, id, dataKey, entry, fallback))
  cache.set(id, entry)
  return entry
}

function release(id) {
  const entry = cache.get(id)
  if (!entry) return

  entry.refCount--
  if (entry.refCount > 0) return

  cache.delete(id)
  entry.stop()
  if (entry.url) URL.revokeObjectURL(entry.url)
}

// Returns the host's meta for media, which is undefined until it's been read
// and null when the media isn't stored yet. It's listened for, so it changes
// once the server has stored the media, or failed to.
export function useMediaMeta(user, host, id) {
  const [meta, setMeta] = useState(undefined)

  useEffect(() => {
    if (!host || !id) return

    const handler = found => setMeta(found ?? null)
    const node = () => user.get([host, "media"]).next(id).next("meta")
    node().on(handler, true)
    return () => node().off(handler)
  }, [user, host, id])

  return meta
}

// Returns {status, url, width, height, percent} for a media id stored by the
// host, where status is loading, ready or failed. The size is known once its
// meta arrives, which can be before the rest of it, and percent is how much
// of the host's copy has been read. Pass dataKey for a bookmark,
// which also has its own copy.
export function useMediaUrl(user, host, id, dataKey) {
  const [state, setState] = useState({status: "loading", url: null})

  useEffect(() => {
    if (!host || !id) return

    const entry = acquire(user, host, id, dataKey)
    const listener = () =>
      setState({
        status: entry.status,
        url: entry.url,
        width: entry.width,
        height: entry.height,
        percent: entry.percent,
      })
    entry.listeners.add(listener)
    listener()
    return () => {
      entry.listeners.delete(listener)
      release(id)
    }
  }, [user, host, id, dataKey])

  return state
}
