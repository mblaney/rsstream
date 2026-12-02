import {useEffect, useState} from "react"
import {itemMediaIds} from "./userData.js"

// Media used by feed items is read ahead of time, so that it's in IndexedDB
// before it's shown. Images go first, then audio and video, one file at a
// time. Holster drops each file from memory once it's no longer used.
const queues = {image: [], audioVideo: []}
const queued = new Set()
// Ids of media that's stored by the host but couldn't be read.
const failed = new Set()
const listeners = new Set()
let context = null
let running = false

function setFailed(id, isFailed) {
  if (isFailed === failed.has(id)) return

  if (isFailed) failed.add(id)
  else failed.delete(id)
  for (const listener of listeners) listener()
}

// Reads media's meta and then each chunk, and returns false when it went
// offline before finishing. Media that isn't stored yet is left for its
// player, which listens for it.
async function read(user, host, id) {
  const media = () => user.get([host, "media"]).next(id)
  const meta = await media().next("meta")
  if (!meta?.mimeType) return navigator.onLine

  for (let idx = 0; idx < meta.chunkCount; idx++) {
    const chunk = await media().next("chunks").next(idx)
    if (chunk?.data) continue
    if (!navigator.onLine) return false

    setFailed(id, true)
    return true
  }
  setFailed(id, false)
  return true
}

// Reads the queued media while online. Anything left is read once the
// browser is back online.
async function run() {
  if (running || !context) return

  running = true
  try {
    while (navigator.onLine) {
      const type = queues.image.length > 0 ? "image" : "audioVideo"
      const id = queues[type].shift()
      if (!id) break

      const done = await read(context.user, context.host, id).catch(err => {
        console.error(err)
        return true
      })
      if (!done) queues[type].unshift(id)
    }
  } finally {
    running = false
  }
}

window.addEventListener("online", run)

// Queues the media used by items, newest first.
export function preloadItems(user, host, items) {
  context = {user, host}
  const newest = [...items].sort((a, b) => b.timestamp - a.timestamp)
  for (const item of newest) {
    const media = itemMediaIds(item)
    for (const type of ["image", "audioVideo"]) {
      for (const id of media[type]) {
        if (queued.has(id)) continue

        queued.add(id)
        queues[type].push(id)
      }
    }
  }
  run()
}

// Returns whether media is stored by the host but couldn't be read ahead of
// time.
export function usePreloadFailed(id) {
  const [isFailed, setIsFailed] = useState(() => failed.has(id))

  useEffect(() => {
    const listener = () => setIsFailed(failed.has(id))
    listeners.add(listener)
    listener()
    return () => listeners.delete(listener)
  }, [id])

  return isFailed
}
