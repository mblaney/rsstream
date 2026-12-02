import {useEffect, useState} from "react"
import Box from "@mui/material/Box"
import Button from "@mui/material/Button"
import Typography from "@mui/material/Typography"
import PictureInPictureAltIcon from "@mui/icons-material/PictureInPictureAlt"
import PlayArrowIcon from "@mui/icons-material/PlayArrow"
import MediaImage from "./MediaImage.jsx"
import MediaProgress from "./MediaProgress.jsx"
import PlaybackControls from "./PlaybackControls.jsx"
import {usePlayer} from "./PinnedPlayer.jsx"
import {useMediaMeta, useMediaUrl} from "../utils/useMediaUrl.js"
import {usePreloadFailed} from "../utils/preloadMedia.js"
import {formatTime, usePlayback} from "../utils/usePlayback.js"
import {readTrack} from "../utils/userData.js"

// Plays media in the item, used for video, and for audio when there's no
// pinned player.
const InlineMedia = ({
  user,
  host,
  id,
  kind,
  dataKey,
  bookmark,
  track,
  info,
}) => {
  const media = useMediaUrl(user, host, id, bookmark ? dataKey : undefined)
  const playback = usePlayback({user, dataKey, id, track, info})

  if (media.status === "failed") {
    return (
      <Typography variant="body2" color="text.secondary">
        This {kind} isn't available.
      </Typography>
    )
  }
  if (media.status === "loading") {
    return <MediaProgress kind={kind} percent={media.percent} sx={{py: 1}} />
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
// operating system's media controls. Set bookmark when it's in a bookmark,
// which also has its own copy.
const MediaPlayer = ({
  user,
  host,
  id,
  kind,
  posterId,
  dataKey,
  bookmark,
  info,
  itemKey,
}) => {
  const player = usePlayer()
  const [playing, setPlaying] = useState(false)
  const [track, setTrack] = useState(null)
  const meta = useMediaMeta(user, host, id)
  const preloadFailed = usePreloadFailed(id)
  const pinned = kind === "audio" && player

  useEffect(() => {
    if (!dataKey) return

    let active = true
    readTrack(user, dataKey, id)
      .then(found => active && setTrack(found))
      .catch(console.error)
    return () => {
      active = false
    }
  }, [user, dataKey, id])

  if (playing && !pinned) {
    return (
      <InlineMedia
        user={user}
        host={host}
        id={id}
        kind={kind}
        dataKey={dataKey}
        bookmark={bookmark}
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

  // A bookmark can play its own copy when the host's isn't there.
  if (!bookmark && meta === null) {
    return (
      <Typography variant="body2" color="text.secondary">
        This {kind} is still being stored.
      </Typography>
    )
  }
  if (!bookmark && meta && !meta.mimeType) {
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
    if (pinned) player.play({id, info: info ?? {}, bookmark, itemKey})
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
          dataKey={bookmark ? dataKey : undefined}
        />
      )}
      {preloadFailed && !bookmark && (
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
