import {useEffect, useRef, useState} from "react"
import Dialog from "@mui/material/Dialog"
import {TransformComponent, TransformWrapper} from "react-zoom-pan-pinch"

// Shows an image over the page at rect, where it is on the page, and pinching,
// panning and double tapping zoom just the image rather than the page. Tapping
// outside the image closes it, as does the back gesture, so it adds an entry
// to the history while it's open. transformRef controls its zoom. With a mouse
// it's shown like a lightbox instead.
export const ImageViewer = ({src, alt, rect, transformRef, onClose}) => {
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  // Only added once, since effects run twice in development.
  const pushed = useRef(false)
  // Set by a pan or pinch, so the tap that ends one doesn't close the viewer.
  const moved = useRef(false)
  // The scale when the current pinch started.
  const pinchScale = useRef(1)
  const imageRef = useRef(null)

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

  // With a mouse it's shown as large as fits, and a click anywhere closes it.
  if (window.matchMedia?.("(pointer: fine)").matches) {
    return (
      <Dialog
        open
        fullScreen
        onClose={close}
        aria-label={alt || "Image"}
        PaperProps={{
          sx: {
            bgcolor: "transparent",
            backgroundImage: "none",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "zoom-out",
          },
          onClick: close,
        }}
        slotProps={{backdrop: {sx: {bgcolor: "rgba(0, 0, 0, 0.6)"}}}}
      >
        <img
          src={src}
          alt={alt}
          style={{maxWidth: "95vw", maxHeight: "95vh", objectFit: "contain"}}
        />
      </Dialog>
    )
  }

  return (
    <Dialog
      open
      fullScreen
      // Shown straight away, since the image on the page is hidden.
      transitionDuration={0}
      onClose={close}
      aria-label={alt || "Image"}
      PaperProps={{
        sx: {bgcolor: "transparent", boxShadow: "none"},
        onClick: event => {
          if (moved.current) {
            moved.current = false
            return
          }
          // The image doesn't receive taps itself, so where it is now, after
          // any zooming, is checked instead.
          const shown = imageRef.current.getBoundingClientRect()
          const onImage =
            event.clientX >= shown.left &&
            event.clientX <= shown.right &&
            event.clientY >= shown.top &&
            event.clientY <= shown.bottom
          if (!onImage) close()
        },
      }}
      slotProps={{backdrop: {sx: {bgcolor: "transparent"}}}}
    >
      <TransformWrapper
        ref={transformRef}
        doubleClick={{mode: "toggle"}}
        onPanningStart={() => {
          moved.current = false
        }}
        onPanning={() => {
          moved.current = true
        }}
        onPinchStart={ref => {
          pinchScale.current = ref.state.scale
        }}
        onPinch={() => {
          moved.current = true
        }}
        // A pinch that ends smaller than it started closes the viewer.
        onPinchStop={ref => {
          if (ref.state.scale < pinchScale.current) close()
        }}
      >
        <TransformComponent
          wrapperStyle={{width: "100%", height: "100%"}}
          contentStyle={{width: "100%", height: "100%", position: "relative"}}
        >
          <img
            ref={imageRef}
            src={src}
            alt={alt}
            style={{
              position: "absolute",
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
            }}
          />
        </TransformComponent>
      </TransformWrapper>
    </Dialog>
  )
}

const distance = ([a, b]) =>
  Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
const middle = ([a, b]) => ({
  x: (a.clientX + b.clientX) / 2,
  y: (a.clientY + b.clientY) / 2,
})

// An image that opens in the viewer when it's tapped, or when a pinch starts
// on it, which doesn't zoom the page. It's hidden while the viewer shows it
// in its place.
export const ZoomableImage = ({src, alt, ...props}) => {
  const imageRef = useRef(null)
  const transformRef = useRef(null)
  // The start of a pinch that opened the viewer.
  const pinch = useRef(null)
  const [rect, setRect] = useState(null)
  const open = () => setRect(imageRef.current.getBoundingClientRect())

  return (
    <>
      <img
        ref={imageRef}
        src={src}
        alt={alt}
        {...props}
        style={{
          maxWidth: "100%",
          height: "auto",
          cursor: "zoom-in",
          touchAction: "pan-x pan-y",
          visibility: rect ? "hidden" : undefined,
          ...props.style,
        }}
        onClick={event => {
          // Feeds often link their images, which opening the viewer replaces.
          event.preventDefault()
          event.stopPropagation()
          open()
        }}
        onTouchStart={event => {
          if (event.touches.length !== 2) return

          pinch.current = {
            distance: distance(event.touches),
            middle: middle(event.touches),
          }
          open()
        }}
        onTouchMove={event => {
          // The pinch that opened the viewer stays with this image, so it
          // zooms the viewer from here, keeping the point it started on
          // between the fingers.
          if (!pinch.current || event.touches.length !== 2) return

          pinch.current.scale = distance(event.touches) / pinch.current.distance
          const scale = Math.max(1, pinch.current.scale)
          const now = middle(event.touches)
          const start = pinch.current.middle
          transformRef.current?.setTransform(
            now.x - start.x * scale,
            now.y - start.y * scale,
            scale,
            0,
          )
        }}
        onTouchEnd={() => {
          // Like a pinch in the viewer, it closes if it ends smaller than it
          // started.
          if (pinch.current?.scale < 1) window.history.back()
          pinch.current = null
        }}
      />
      {rect && (
        <ImageViewer
          src={src}
          alt={alt}
          rect={rect}
          transformRef={transformRef}
          onClose={() => setRect(null)}
        />
      )}
    </>
  )
}
