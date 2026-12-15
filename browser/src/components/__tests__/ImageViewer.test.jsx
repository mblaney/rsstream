import {describe, it, expect} from "vitest"
import {act, fireEvent, render, screen, waitFor} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import {ZoomableImage} from "../ImageViewer"

describe("ZoomableImage", () => {
  it("opens the image over itself when it's tapped, hiding the original", async () => {
    render(<ZoomableImage src="photo.png" alt="A photo" />)
    const image = screen.getByRole("img", {name: "A photo"})
    image.getBoundingClientRect = () => ({
      left: 10,
      top: 120,
      width: 300,
      height: 200,
    })

    await userEvent.click(image)

    const viewer = await screen.findByRole("dialog")
    const shown = viewer.querySelector("img")
    expect(shown).toHaveAttribute("src", "photo.png")
    expect(shown.style).toMatchObject({
      left: "10px",
      top: "120px",
      width: "300px",
      height: "200px",
    })
    expect(image.style.visibility).toBe("hidden")
    // The page shows through behind the image.
    expect(getComputedStyle(viewer).backgroundColor).toBe("rgba(0, 0, 0, 0)")
  })

  it("doesn't follow a link around the image", () => {
    render(
      <a href="https://example.com/">
        <ZoomableImage src="photo.png" alt="A photo" />
      </a>,
    )

    // fireEvent returns false when the event's default was prevented.
    expect(fireEvent.click(screen.getByRole("img"))).toBe(false)
  })

  it("opens when a pinch starts on it, without zooming the page", async () => {
    render(<ZoomableImage src="photo.png" alt="A photo" />)
    const image = screen.getByRole("img")
    expect(image.style.touchAction).toBe("pan-x pan-y")

    fireEvent.touchStart(image, {touches: [{}]})
    expect(screen.queryByRole("dialog")).toBeNull()
    fireEvent.touchStart(image, {touches: [{}, {}]})

    expect(await screen.findByRole("dialog")).toBeTruthy()
  })

  it("closes when the pinch that opened it ends smaller", async () => {
    render(<ZoomableImage src="photo.png" alt="A photo" />)
    const image = screen.getByRole("img")
    const touches = gap => [
      {clientX: 100 - gap, clientY: 100},
      {clientX: 100 + gap, clientY: 100},
    ]

    fireEvent.touchStart(image, {touches: touches(50)})
    await screen.findByRole("dialog")
    fireEvent.touchMove(image, {touches: touches(80)})
    fireEvent.touchMove(image, {touches: touches(30)})
    fireEvent.touchEnd(image, {touches: []})

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })

  it("shows the image as large as fits with a mouse, closing on a click", async () => {
    const matchMedia = window.matchMedia
    window.matchMedia = query => ({matches: query === "(pointer: fine)"})
    try {
      render(<ZoomableImage src="photo.png" alt="A photo" />)
      await userEvent.click(screen.getByRole("img"))
      const viewer = await screen.findByRole("dialog")
      expect(viewer.querySelector("img").style.maxWidth).toBe("95vw")

      fireEvent.click(viewer.querySelector("img"))
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    } finally {
      window.matchMedia = matchMedia
    }
  })

  it("closes when tapped outside the image, or with the back gesture", async () => {
    render(<ZoomableImage src="photo.png" alt="A photo" />)

    await userEvent.click(screen.getByRole("img"))
    const viewer = await screen.findByRole("dialog")
    viewer.querySelector("img").getBoundingClientRect = () => ({
      left: 10,
      top: 100,
      right: 310,
      bottom: 300,
    })
    // The image doesn't receive taps, so a tap over it reaches the viewer.
    fireEvent.click(viewer, {clientX: 100, clientY: 200})
    expect(screen.getByRole("dialog")).toBeTruthy()
    fireEvent.click(viewer, {clientX: 100, clientY: 400})
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    await userEvent.click(screen.getByRole("img"))
    await screen.findByRole("dialog")
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"))
    })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })
})
