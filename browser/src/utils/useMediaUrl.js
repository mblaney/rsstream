import {useEffect, useState} from "react"
import {mediaUrl} from "@mblaney/holster-browser"

// Returns the host's meta for media, which is undefined until it's been read
// and null when the media isn't stored yet. It's listened for, so it changes
// once the server has stored the media, or failed to.
export function useMediaMeta(user, host, id) {
  const [meta, setMeta] = useState(undefined)

  useEffect(() => {
    if (!host || !id) return

    const handler = found => setMeta(found ?? null)
    user.get([host, "media"]).next(id).next("meta").on(handler, true)
    return () => user.get([host, "media"]).next(id).next("meta").off(handler)
  }, [user, host, id])

  return meta
}

// Returns {status, url, width, height} for a media id stored by the host,
// where status is loading, ready or failed. The url is served by the service
// worker, which reads the media from holster as it's needed. Meta without a
// blob has been deleted, or failed to store. A bookmark passes its own saved
// meta, which is used instead of the host's.
export function useMediaUrl(user, host, id, saved) {
  const hostMeta = useMediaMeta(user, host, saved ? null : id)
  const meta = saved ?? hostMeta
  const url = mediaUrl(meta?.blob)
  if (url) {
    return {status: "ready", url, width: meta.width, height: meta.height}
  }
  return {status: meta ? "failed" : "loading", url: null}
}
