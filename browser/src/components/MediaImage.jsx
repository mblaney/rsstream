import Skeleton from "@mui/material/Skeleton"
import BrokenImageIcon from "@mui/icons-material/BrokenImage"
import {useMediaUrl} from "../utils/useMediaUrl.js"

// An image stored by the host, with a placeholder until it's ready. Pass
// dataKey for a bookmark, which also has its own copy.
const MediaImage = ({user, host, id, alt, dataKey}) => {
  const {status, url} = useMediaUrl(user, host, id, dataKey)

  if (status === "failed") {
    return <BrokenImageIcon color="disabled" titleAccess={alt || undefined} />
  }
  if (status === "loading") {
    return (
      <Skeleton
        variant="rectangular"
        sx={{
          display: "inline-block",
          width: "100%",
          maxWidth: 400,
          height: 200,
        }}
      />
    )
  }
  return <img src={url} alt={alt} style={{maxWidth: "100%"}} />
}

export default MediaImage
