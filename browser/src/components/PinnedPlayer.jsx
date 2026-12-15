import {createContext, useContext, useEffect, useState} from "react"
import Box from "@mui/material/Box"
import IconButton from "@mui/material/IconButton"
import LinearProgress from "@mui/material/LinearProgress"
import Link from "@mui/material/Link"
import Paper from "@mui/material/Paper"
import Typography from "@mui/material/Typography"
import CloseIcon from "@mui/icons-material/Close"
import PlaybackControls from "./PlaybackControls.jsx"
import {useMediaUrl} from "../utils/useMediaUrl.js"
import {usePlayback} from "../utils/usePlayback.js"
import {readTrack} from "../utils/userData.js"

const PlayerContext = createContext(null)

// The pinned player, or null outside a PlayerProvider.
export const usePlayer = () => useContext(PlayerContext)

// The audio that's playing is kept here so it's shown again after a reload.
const STORAGE_KEY = "playing"

function restore() {
  try {
    const media = JSON.parse(localStorage.getItem(STORAGE_KEY))
    return media?.id ? {...media, autoplay: false} : null
  } catch {
    return null
  }
}

function store(media) {
  try {
    if (media) localStorage.setItem(STORAGE_KEY, JSON.stringify(media))
    else localStorage.removeItem(STORAGE_KEY)
  } catch {
    // It still plays, it just isn't restored after a reload.
  }
}

const PinnedBar = ({user, host, dataKey, media, setPaused, close}) => {
  // Undefined until the track is read, which waits for the data key, so that
  // the audio starts from where the reader got up to. After a reload the key
  // arrives after the player is shown.
  const [track, setTrack] = useState(undefined)
  const loaded = useMediaUrl(user, host, media.id, media.saved)
  const playback = usePlayback({
    user,
    dataKey,
    id: media.id,
    track,
    info: media.info,
  })

  useEffect(() => {
    if (!dataKey) return

    readTrack(user, dataKey, media.id)
      .catch(console.error)
      .then(found => setTrack(found ?? null))
  }, [user, dataKey, media.id])

  const showItem = () => {
    const item = document.querySelector(
      `[data-item-key="${CSS.escape(media.itemKey ?? "")}"]`,
    )
    item?.scrollIntoView({behavior: "smooth", block: "start"})
  }
  const ready = loaded.status === "ready" && track !== undefined
  const closePlayer = () => {
    playback.save()
    close()
  }

  return (
    <Paper
      elevation={8}
      square
      sx={{
        position: "fixed",
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: theme => theme.zIndex.appBar,
        px: 2,
        pt: 1,
        pb: "calc(8px + env(safe-area-inset-bottom))",
      }}
    >
      <Box sx={{display: "flex", alignItems: "center", gap: 1}}>
        <Link
          component="button"
          onClick={showItem}
          sx={{display: "block", minWidth: 0, textAlign: "left"}}
        >
          <Typography noWrap variant="body2" component="span" display="block">
            {media.info?.title}
          </Typography>
        </Link>
        {ready && (
          <PlaybackControls
            playback={playback}
            sx={{flexWrap: "nowrap", flexShrink: 0, gap: 0}}
          />
        )}
        <IconButton
          aria-label="Close player"
          onClick={closePlayer}
          sx={{ml: "auto"}}
        >
          <CloseIcon />
        </IconButton>
      </Box>
      <Typography noWrap variant="caption" color="text.secondary" component="p">
        {media.info?.artist}
      </Typography>
      {loaded.status === "failed" && (
        <Typography variant="body2" color="text.secondary">
          This audio isn't available.
        </Typography>
      )}
      {(loaded.status === "loading" || track === undefined) &&
        loaded.status !== "failed" && (
          <LinearProgress aria-label="Loading audio" sx={{my: 1}} />
        )}
      {ready && (
        <audio
          ref={playback.ref}
          controls
          autoPlay={media.autoplay}
          src={loaded.url}
          style={{width: "100%"}}
          {...playback.events}
          onPlay={event => {
            playback.events.onPlay(event)
            setPaused(false)
          }}
          onPause={event => {
            playback.events.onPause(event)
            setPaused(true)
          }}
        />
      )}
    </Paper>
  )
}

// Holds the audio that's playing, shown in a bar pinned to the bottom of the
// page so it keeps playing while other items are read. Items start it with
// play({id, info, saved, itemKey}), where saved is a bookmark's meta.
export const PlayerProvider = ({user, host, dataKey, children}) => {
  const [media, setMedia] = useState(restore)
  const [paused, setPaused] = useState(true)

  const player = {
    media,
    paused,
    play: next => {
      setMedia({...next, autoplay: true})
      setPaused(false)
      store(next)
    },
    close: () => {
      setMedia(null)
      setPaused(true)
      store(null)
    },
  }

  return (
    <PlayerContext.Provider value={player}>
      {children}
      {media && user.is && host && (
        <>
          {/* Keeps the end of the page clear of the pinned bar. */}
          <Box sx={{height: 160}} />
          <PinnedBar
            key={media.id}
            user={user}
            host={host}
            dataKey={dataKey}
            media={media}
            setPaused={setPaused}
            close={player.close}
          />
        </>
      )}
    </PlayerContext.Provider>
  )
}
