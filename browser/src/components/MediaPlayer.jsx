import {useEffect, useState} from "react"
import Box from "@mui/material/Box"
import Button from "@mui/material/Button"
import LinearProgress from "@mui/material/LinearProgress"
import Typography from "@mui/material/Typography"
import PictureInPictureAltIcon from "@mui/icons-material/PictureInPictureAlt"
import PlayArrowIcon from "@mui/icons-material/PlayArrow"
import MediaImage from "./MediaImage.jsx"
import PlaybackControls from "./PlaybackControls.jsx"
import {usePlayer} from "./PinnedPlayer.jsx"
import {useMediaMeta, useMediaUrl} from "../utils/useMediaUrl.js"
import {usePreloadFailed} from "../utils/preloadMedia.js"
import {formatTime, usePlayback} from "../utils/usePlayback.js"
import {decryptTrack, trackId} from "../utils/userData.js"

// Plays media in the item, used for video, and for audio when there's no
// pinned player.
const InlineMedia = ({user, host, id, kind, saved, dataKey, track, info}) => {
  const media = useMediaUrl(user, host, id, saved)
  const playback = usePlayback({user, dataKey, id, track, info})

  if (media.status === "failed") {
    return (
      <Typography variant="body2" color="text.secondary">
        This {kind} isn't available.
      </Typography>
    )
  }
  if (media.status === "loading") {
    return <LinearProgress aria-label={`Loading ${kind}`} sx={{my: 1}} />
  }

  const pictureInPicture =
    kind === "video" && document.pictureInPictureEnabled ? (
      <Button
        size="small"
        startIcon={<PictureInPictureAltIcon />}
        onClick={() =>
          playback.ref.current?.requestPictureInPicture().catch(console.error)
        }
      >
        Picture in picture
      </Button>
    ) : null
  return (
    <Box>
      {kind === "video" ? (
        <video
          ref={playback.ref}
          controls
          autoPlay
          src={media.url}
          style={{maxWidth: "100%"}}
          {...playback.events}
        />
      ) : (
        <audio
          ref={playback.ref}
          controls
          autoPlay
          src={media.url}
          style={{width: "100%"}}
          {...playback.events}
        />
      )}
      <PlaybackControls playback={playback}>
        {pictureInPicture}
      </PlaybackControls>
    </Box>
  )
}

// Audio or video stored by the host. It's only loaded once play is pressed,
// since it can be large, and starts from where the reader got up to. Audio
// plays in the pinned player when there is one, so it keeps playing while
// other items are read, and video plays in the item. A video shows its poster
// until it plays. info is the title, artist and artwork shown in the
// operating system's media controls. A bookmark passes savedMedia, its saved
// meta by media id.
const MediaPlayer = ({
  user,
  host,
  id,
  kind,
  posterId,
  dataKey,
  savedMedia,
  info,
  itemKey,
}) => {
  const player = usePlayer()
  const [playing, setPlaying] = useState(false)
  const [track, setTrack] = useState(null)
  const saved = savedMedia?.[id]
  const hostMeta = useMediaMeta(user, host, saved ? null : id)
  const meta = saved ?? hostMeta
  const preloadFailed = usePreloadFailed(id)
  const pinned = kind === "audio" && player

  // Listened for, so it shows where playing got up to, on any device.
  useEffect(() => {
    if (!dataKey) return

    let active = true
    let tid = null
    const chain = () => user.get("public").next("track").next(tid)
    const handler = enc => {
      decryptTrack(enc, dataKey)
        .then(found => active && setTrack(found))
        .catch(console.error)
    }
    trackId(dataKey, id)
      .then(found => {
        if (!active) return

        tid = found
        chain().on(handler, true)
      })
      .catch(console.error)
    return () => {
      active = false
      if (tid) chain().off(handler)
    }
  }, [user, dataKey, id])

  if (playing && !pinned) {
    return (
      <InlineMedia
        user={user}
        host={host}
        id={id}
        kind={kind}
        saved={saved}
        dataKey={dataKey}
        track={track}
        info={info ?? {}}
      />
    )
  }
  if (pinned && player.media?.id === id) {
    return (
      <Typography variant="body2" color="text.secondary">
        {player.paused ? "Paused" : "Playing"} in the player below
      </Typography>
    )
  }

  if (meta === null) {
    return (
      <Typography variant="body2" color="text.secondary">
        This {kind} is still being stored.
      </Typography>
    )
  }
  if (meta && !meta.blob) {
    return (
      <Typography variant="body2" color="text.secondary">
        This {kind} isn't available.
      </Typography>
    )
  }

  // The same rule as usePlayback, which resumes unless it's at the end.
  const atEnd = track && track.time >= track.duration - 5
  const label = atEnd
    ? "Play again"
    : track?.time > 5
      ? `Resume from ${formatTime(track.time)}`
      : `Play ${kind}`
  const play = () => {
    if (pinned) player.play({id, info: info ?? {}, saved, itemKey})
    else setPlaying(true)
  }
  return (
    <Box>
      {posterId && (
        <MediaImage
          user={user}
          host={host}
          id={posterId}
          alt=""
          saved={savedMedia?.[posterId]}
        />
      )}
      {preloadFailed && (
        <Typography variant="body2" color="text.secondary">
          This {kind} couldn't be loaded.
        </Typography>
      )}
      <Button size="small" startIcon={<PlayArrowIcon />} onClick={play}>
        {label}
      </Button>
      {meta?.size > 0 && (
        <Typography variant="caption" color="text.secondary">
          {Math.max(1, Math.round(meta.size / 1048576))} MB
        </Typography>
      )}
    </Box>
  )
}

export default MediaPlayer
