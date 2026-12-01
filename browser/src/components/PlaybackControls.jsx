import Box from "@mui/material/Box"
import Button from "@mui/material/Button"
import {BACK, FORWARD} from "../utils/usePlayback.js"

// Skip and speed buttons for a player using usePlayback. children are shown
// after them.
const PlaybackControls = ({playback, sx, children}) => (
  <Box
    sx={{
      display: "flex",
      flexWrap: "wrap",
      gap: 1,
      // Keeps "s" lowercase, and the buttons only as wide as their text.
      "& .MuiButton-root": {textTransform: "none", minWidth: 0},
      ...sx,
    }}
  >
    <Button
      size="small"
      aria-label={`Back ${BACK} seconds`}
      onClick={() => playback.skip(-BACK)}
    >
      -{BACK}s
    </Button>
    <Button
      size="small"
      aria-label={`Forward ${FORWARD} seconds`}
      onClick={() => playback.skip(FORWARD)}
    >
      +{FORWARD}s
    </Button>
    <Button
      size="small"
      aria-label="Playback speed"
      onClick={playback.nextRate}
    >
      {playback.rate}×
    </Button>
    {children}
  </Box>
)

export default PlaybackControls
