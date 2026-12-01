import {useEffect, useRef, useState} from "react"
import Dialog from "@mui/material/Dialog"
import IconButton from "@mui/material/IconButton"
import CloseIcon from "@mui/icons-material/Close"
import {TransformComponent, TransformWrapper} from "react-zoom-pan-pinch"

// Shows an image full screen over the page, where pinching,
// panning and double tapping zoom just the image rather than the page. The
// back gesture closes it, so it adds an entry to the history while it's open.
export const ImageViewer = ({src, alt, onClose}) => {
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  // Only added once, since effects run twice in development.
  const pushed = useRef(false)

  useEffect(() => {
    if (!pushed.current) {
      window.history.pushState({imageViewer: true}, "")
      pushed.current = true
    }
    const back = () => onCloseRef.current()
    window.addEventListener("popstate", back)
    return () => window.removeEventListener("popstate", back)
  }, [])

  // Going back removes the history entry, and closes the viewer.
  const close = () => window.history.back()

  return (
    <Dialog
      open
      fullScreen
      onClose={close}
      aria-label={alt || "Image"}
      PaperProps={{sx: {bgcolor: "transparent", boxShadow: "none"}}}
      slotProps={{backdrop: {sx: {bgcolor: "transparent"}}}}
    >
      <IconButton
        aria-label="Close image"
        onClick={close}
        sx={{
          position: "absolute",
          top: "calc(8px + env(safe-area-inset-top))",
          right: 8,
          zIndex: 1,
          color: "white",
          // Visible over whatever the page shows behind it.
          bgcolor: "rgba(0, 0, 0, 0.5)",
          "&:hover": {bgcolor: "rgba(0, 0, 0, 0.7)"},
        }}
      >
        <CloseIcon />
      </IconButton>
      <TransformWrapper doubleClick={{mode: "toggle"}}>
        <TransformComponent
          wrapperStyle={{width: "100%", height: "100%"}}
          contentStyle={{
            width: "100%",
            height: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <img
            src={src}
            alt={alt}
            style={{maxWidth: "100%", maxHeight: "100%"}}
          />
        </TransformComponent>
      </TransformWrapper>
    </Dialog>
  )
}

// An image that opens in the viewer when it's tapped, or when a pinch starts
// on it, which doesn't zoom the page.
export const ZoomableImage = ({src, alt, ...props}) => {
  const [open, setOpen] = useState(false)

  return (
    <>
      <img
        src={src}
        alt={alt}
        {...props}
        style={{
          maxWidth: "100%",
          height: "auto",
          cursor: "zoom-in",
          touchAction: "pan-x pan-y",
          ...props.style,
        }}
        onClick={event => {
          // Feeds often link their images, which opening the viewer replaces.
          event.preventDefault()
          event.stopPropagation()
          setOpen(true)
        }}
        onTouchStart={event => {
          if (event.touches.length === 2) setOpen(true)
        }}
      />
      {open && (
        <ImageViewer src={src} alt={alt} onClose={() => setOpen(false)} />
      )}
    </>
  )
}
