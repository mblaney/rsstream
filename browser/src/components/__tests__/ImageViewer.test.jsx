import {describe, it, expect} from "vitest"
import {act, fireEvent, render, screen, waitFor} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import {ZoomableImage} from "../ImageViewer"

describe("ZoomableImage", () => {
  it("opens the image full screen when it's tapped", async () => {
    render(<ZoomableImage src="photo.png" alt="A photo" />)

    await userEvent.click(screen.getByRole("img", {name: "A photo"}))

    const viewer = await screen.findByRole("dialog")
    expect(viewer.querySelector("img")).toHaveAttribute("src", "photo.png")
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

  it("closes with the close button or the back gesture", async () => {
    render(<ZoomableImage src="photo.png" alt="A photo" />)

    await userEvent.click(screen.getByRole("img"))
    await userEvent.click(
      await screen.findByRole("button", {name: "Close image"}),
    )
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    await userEvent.click(screen.getByRole("img"))
    await screen.findByRole("dialog")
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"))
    })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })
})
