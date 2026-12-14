import {describe, it, expect} from "vitest"
import {act, render, screen} from "@testing-library/react"
import MediaImage from "../MediaImage"

const ref = "a".repeat(43)
const blob = {"#": "&" + ref}

// The host's media meta by id, with listeners that can be fired from a test.
function createMockUser(media) {
  const listeners = new Map()
  return {
    listeners,
    get: path => {
      expect(path).toEqual(["host-pub", "media"])
      return {
        next: id => ({
          next: () => ({
            on: cb => {
              listeners.set(id, cb)
              cb(media[id] ?? null)
            },
            off: () => listeners.delete(id),
          }),
        }),
      }
    },
  }
}

describe("MediaImage", () => {
  it("shows a placeholder until the image is stored, then the image", async () => {
    const user = createMockUser({})
    render(<MediaImage user={user} host="host-pub" id="a" alt="photo" />)

    expect(screen.queryByRole("img")).toBeNull()
    expect(document.querySelector(".MuiSkeleton-root")).toBeTruthy()

    await act(async () => {
      user.listeners.get("a")({mimeType: "image/webp", blob})
    })

    expect(screen.getByRole("img")).toHaveAttribute("src", "/media/" + ref)
    expect(screen.getByRole("img")).toHaveAttribute("alt", "photo")
  })

  it("shows a bookmark's saved image without the host's meta", async () => {
    const user = createMockUser({})
    const saved = {mimeType: "image/webp", blob}
    render(
      <MediaImage
        user={user}
        host="host-pub"
        id="s"
        alt="saved"
        saved={saved}
      />,
    )

    expect(screen.getByRole("img")).toHaveAttribute("src", "/media/" + ref)
    expect(user.listeners.has("s")).toBe(false)
  })

  it("shows a broken image when the image failed", async () => {
    const user = createMockUser({b: {failed: true}})
    await act(async () => {
      render(<MediaImage user={user} host="host-pub" id="b" alt="photo" />)
    })

    expect(screen.getByTestId("BrokenImageIcon")).toBeTruthy()
  })

  it("shows a broken image when the host deleted it", async () => {
    const user = createMockUser({f: {mimeType: null, blob: null}})
    await act(async () => {
      render(<MediaImage user={user} host="host-pub" id="f" alt="" />)
    })

    expect(screen.getByTestId("BrokenImageIcon")).toBeTruthy()
  })

  it("stops listening once nothing shows the image", () => {
    const user = createMockUser({})
    const {unmount} = render(
      <MediaImage user={user} host="host-pub" id="c" alt="" />,
    )
    expect(user.listeners.has("c")).toBe(true)
    unmount()
    expect(user.listeners.has("c")).toBe(false)
  })

  it("sizes the placeholder from the feed's width and height", async () => {
    const user = createMockUser({})
    await act(async () => {
      render(
        <MediaImage
          user={user}
          host="host-pub"
          id="g"
          alt=""
          width="1600"
          height="900"
        />,
      )
    })

    // Scaled to fit within 800px, as the server stores it.
    const skeleton = document.querySelector(".MuiSkeleton-root")
    expect(getComputedStyle(skeleton).maxWidth).toBe("800px")
    // jsdom leaves the spaces out.
    expect(getComputedStyle(skeleton).aspectRatio).toBe("800/450")
  })

  it("gives a stored image its size", async () => {
    const meta = {mimeType: "image/webp", width: 640, height: 480, blob}
    const user = createMockUser({i: meta})
    await act(async () => {
      render(<MediaImage user={user} host="host-pub" id="i" alt="photo" />)
    })

    const img = screen.getByRole("img")
    expect(img).toHaveAttribute("width", "640")
    expect(img).toHaveAttribute("height", "480")
  })
})
