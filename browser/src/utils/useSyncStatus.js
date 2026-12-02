import {useEffect, useRef, useState} from "react"
import {amber, blue, green} from "@mui/material/colors"

// The server writes its time to status every 5 seconds, so an older time
// means updates aren't arriving.
const STALE = 10000

const statuses = {
  offline: {color: blue[500], label: "Offline"},
  waiting: {color: amber[500], label: "Waiting for updates"},
  receiving: {color: green[500], label: "Receiving updates"},
}

// Returns the app bar status for the host's heartbeat. State only changes
// when the status does, so the app isn't rendered for every heartbeat.
export function useSyncStatus(user, host) {
  const [online, setOnline] = useState(navigator.onLine)
  const [stale, setStale] = useState(true)
  const timer = useRef(null)

  useEffect(() => {
    if (!host) return

    const handler = status => {
      const age = Date.now() - (status?.time ?? 0)
      clearTimeout(timer.current)
      if (age >= STALE) {
        setStale(true)
        return
      }

      setStale(false)
      timer.current = setTimeout(() => setStale(true), STALE - age)
    }
    user.get([host, "status"]).on(handler, true)

    return () => {
      clearTimeout(timer.current)
      user.get([host, "status"]).off(handler)
    }
  }, [user, host])

  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    window.addEventListener("online", update)
    window.addEventListener("offline", update)
    return () => {
      window.removeEventListener("online", update)
      window.removeEventListener("offline", update)
    }
  }, [])

  if (!online) return statuses.offline
  return stale ? statuses.waiting : statuses.receiving
}
