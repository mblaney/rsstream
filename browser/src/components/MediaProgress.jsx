import Box from "@mui/material/Box"
import LinearProgress from "@mui/material/LinearProgress"
import Typography from "@mui/material/Typography"

// Shows how much of some media has loaded, once that's known.
const MediaProgress = ({kind, percent, sx}) => (
  <Box sx={{display: "flex", alignItems: "center", gap: 1, ...sx}}>
    <LinearProgress
      aria-label={`Loading ${kind}`}
      variant={percent === undefined ? "indeterminate" : "determinate"}
      value={percent ?? 0}
      sx={{flexGrow: 1}}
    />
    {percent !== undefined && (
      <Typography variant="caption" color="text.secondary">
        {percent}%
      </Typography>
    )}
  </Box>
)

export default MediaProgress
