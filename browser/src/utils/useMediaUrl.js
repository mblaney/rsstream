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

function ready(entry, parts, mimeType) {
  if (entry.status === "ready" || entry.refCount === 0) return

  entry.stop()
  const blob = new Blob(parts.map(base64ToBytes), {type: mimeType})
  update(entry, {status: "ready", url: URL.createObjectURL(blob)})
}

// Listens for the host's media, which the server writes meta for once an
// image is stored, or failed. Meta without a mimeType has been deleted.
function listenToHost(user, host, id, dataKey, entry) {
  const handler = async meta => {
    if (!meta || entry.status === "ready") return

    if (!meta.mimeType) {
      update(entry, {status: "failed"})
      return
    }

    const chunks = await user.get([host, "media"]).next(id).next("chunks")
    const parts = chunkData(chunks).map(chunk => chunk.data)
    if (parts.length !== meta.chunkCount) return

    // A bookmark that didn't have its own copy yet gets one.
    if (dataKey && entry.status === "loading" && !entry.copied) {
      entry.copied = true
      copyMedia(user, host, dataKey, id).catch(console.error)
    }
    ready(entry, parts, meta.mimeType)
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

    entry.copied = true
    ready(entry, parts, meta.mimeType)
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
  const stops = [listenToHost(user, host, id, dataKey, entry)]
  entry.stop = () => {
    for (const stop of stops) stop()
    stops.length = 0
  }
  if (dataKey) {
    mediaCopyId(dataKey, id).then(copyId => {
      if (entry.status !== "ready" && entry.refCount > 0) {
        stops.push(listenToCopy(user, copyId, dataKey, entry))
      }
    })
  }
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

// Returns {status, url} for a media id stored by the host, where status is
// loading, ready or failed. Pass dataKey for a bookmark, which also has its
// own copy.
export function useMediaUrl(user, host, id, dataKey) {
  const [state, setState] = useState({status: "loading", url: null})

  useEffect(() => {
    if (!host || !id) return

    const entry = acquire(user, host, id, dataKey)
    const listener = () => setState({status: entry.status, url: entry.url})
    entry.listeners.add(listener)
    listener()
    return () => {
      entry.listeners.delete(listener)
      release(id)
    }
  }, [user, host, id, dataKey])

  return state
}
