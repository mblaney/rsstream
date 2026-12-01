import {useEffect, useRef, useState} from "react"
import {saveTrack} from "./userData.js"

export const RATES = [1, 1.25, 1.5, 2]
export const BACK = 15
export const FORWARD = 30
// While playing, the track is saved at least this often.
const SAVE_INTERVAL = 15000

// The element that's playing, so starting another one pauses it.
let current = null

function storedRate() {
  try {
    return Number(localStorage.getItem("playbackRate")) || 1
  } catch {
    return 1
  }
}

export function formatTime(seconds) {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = String(Math.floor(seconds % 60)).padStart(2, "0")
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`
}

function skip(element, seconds) {
  if (!element) return

  const end = Number.isFinite(element.duration) ? element.duration : Infinity
  element.currentTime = Math.min(
    end,
    Math.max(0, element.currentTime + seconds),
  )
}

// Gives the operating system's media controls to this element. Other apps can
// take them while it's paused, so it's done again whenever it plays.
function claimSession(element, {title, artist, artwork}) {
  if (!("mediaSession" in navigator) || typeof MediaMetadata === "undefined") {
    return
  }

  const session = navigator.mediaSession
  session.metadata = new MediaMetadata({
    title,
    artist,
    artwork: artwork ? [{src: artwork}] : [],
  })
  const handlers = {
    play: () => element.play(),
    pause: () => element.pause(),
    seekbackward: details => skip(element, -(details.seekOffset ?? BACK)),
    seekforward: details => skip(element, details.seekOffset ?? FORWARD),
    seekto: details => (element.currentTime = details.seekTime),
  }
  for (const [action, handler] of Object.entries(handlers)) {
    try {
      session.setActionHandler(action, handler)
    } catch {
      // Not every browser supports every action.
    }
  }
  session.playbackState = element.paused ? "paused" : "playing"
}

function updatePosition(element) {
  const session = navigator.mediaSession
  if (!session?.setPositionState || !Number.isFinite(element.duration)) return

  session.setPositionState({
    duration: element.duration,
    playbackRate: element.playbackRate,
    position: Math.min(element.currentTime, element.duration),
  })
}

// Plays audio or video from where the reader got up to and keeps their track,
// with skipping and speed, the operating system's media controls, and only one
// element playing at a time. info is the title, artist and artwork shown in
// the media controls. Returns a ref for the element and events to give it.
export function usePlayback({user, dataKey, id, track, info}) {
  const ref = useRef(null)
  const lastSave = useRef(0)
  const infoRef = useRef(info)
  infoRef.current = info
  const [rate, setRate] = useState(storedRate)

  // Saves where the reader is up to, which is the end once it's ended.
  const save = ended => {
    const element = ref.current
    if (!element || !dataKey || !Number.isFinite(element.duration)) return

    lastSave.current = Date.now()
    saveTrack(user, dataKey, id, {
      time: ended ? element.duration : element.currentTime,
      duration: element.duration,
      updated: Date.now(),
    }).catch(console.error)
  }
  const saveRef = useRef(save)
  saveRef.current = save

  // Coming back to the page gives the controls back to a paused element, and
  // leaving it, including to reload, saves where the reader is up to.
  useEffect(() => {
    const visible = () => {
      if (!ref.current || current !== ref.current) return

      if (document.visibilityState === "visible") {
        claimSession(ref.current, infoRef.current)
      } else {
        saveRef.current()
      }
    }
    document.addEventListener("visibilitychange", visible)
    return () => {
      document.removeEventListener("visibilitychange", visible)
      if (current && !current.isConnected) current = null
    }
  }, [])

  const events = {
    onLoadedMetadata: event => {
      const element = event.currentTarget
      element.playbackRate = rate
      // Starts from where the reader got up to, unless that's the end.
      if (track && track.time < element.duration - 5) {
        element.currentTime = track.time
      }
    },
    onPlay: event => {
      const element = event.currentTarget
      if (current && current !== element) current.pause()
      current = element
      claimSession(element, infoRef.current)
      if (navigator.mediaSession) {
        navigator.mediaSession.playbackState = "playing"
      }
    },
    onPause: () => {
      if (navigator.mediaSession) {
        navigator.mediaSession.playbackState = "paused"
      }
      save()
    },
    onSeeked: () => save(),
    onEnded: () => save(true),
    onTimeUpdate: event => {
      updatePosition(event.currentTarget)
      if (Date.now() - lastSave.current > SAVE_INTERVAL) save()
    },
  }

  const nextRate = () => {
    const next = RATES[(RATES.indexOf(rate) + 1) % RATES.length]
    setRate(next)
    if (ref.current) ref.current.playbackRate = next
    try {
      localStorage.setItem("playbackRate", String(next))
    } catch {
      // The rate still applies to this page.
    }
  }

  return {
    ref,
    rate,
    nextRate,
    events,
    save,
    skip: seconds => skip(ref.current, seconds),
  }
}
