import Skeleton from "@mui/material/Skeleton"
import BrokenImageIcon from "@mui/icons-material/BrokenImage"
import {ZoomableImage} from "./ImageViewer.jsx"
import {useMediaUrl} from "../utils/useMediaUrl.js"

// The server resizes images to fit within this many pixels.
const MAX_SIZE = 800

// Returns the size an image will be stored at, from its stored size or the
// width and height attributes the feed gave it.
function displaySize(stored, width, height) {
  if (stored.width && stored.height) return stored

  const w = Number(width)
  const h = Number(height)
  if (!(w > 0) || !(h > 0)) return null

  const scale = Math.min(1, MAX_SIZE / w, MAX_SIZE / h)
  return {width: Math.round(w * scale), height: Math.round(h * scale)}
}

// An image stored by the host, with a placeholder until it's ready that's the
// same size when it's known. Pass dataKey for a bookmark, which also has its
// own copy.
const MediaImage = ({user, host, id, alt, width, height, dataKey}) => {
  const media = useMediaUrl(user, host, id, dataKey)
  const size = displaySize(media, width, height)

  if (media.status === "failed") {
    return <BrokenImageIcon color="disabled" titleAccess={alt || undefined} />
  }
  if (media.status === "loading") {
    return (
      <Skeleton
        variant="rectangular"
        sx={
          size
            ? {
                display: "inline-block",
                width: "100%",
                maxWidth: size.width,
                height: "auto",
                aspectRatio: `${size.width} / ${size.height}`,
              }
            : {
                display: "inline-block",
                width: "100%",
                maxWidth: 400,
                height: 200,
              }
        }
      />
    )
  }
  return (
    <ZoomableImage
      src={media.url}
      alt={alt}
      width={size?.width}
      height={size?.height}
    />
  )
}

export default MediaImage
