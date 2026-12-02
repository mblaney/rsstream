import {describe, it, expect, beforeEach, vi} from "vitest"
import {act, render, screen, waitFor} from "@testing-library/react"
import SEA from "@mblaney/holster/src/sea.js"
import MediaImage from "../MediaImage"
import {mediaCopyId} from "../../utils/userData.js"

// A chunk that's still being read.
const reading = Symbol("reading")

// The host's media and a bookmark's copies by id, with meta listeners that
// can be fired from a test.
function createMockUser(media, copies = {}) {
  const listeners = new Map()
  const chain = nodes => ({
    next: id => ({
      next: key => {
        if (key === "chunks") {
          // Awaiting the chain gives the chunks read, or one chunk by index.
          return {
            then: resolve => resolve(nodes[id]?.chunks ?? null),
            next: idx => ({
              then: resolve => {
                const chunk = nodes[id]?.chunks?.[idx]
                if (chunk !== reading) resolve(chunk ?? null)
              },
            }),
          }
        }
        return {
          then: resolve => resolve(nodes[id]?.meta ?? null),
          on: vi.fn(cb => {
            listeners.set(id, cb)
            cb(nodes[id]?.meta ?? null)
          }),
          off: vi.fn(() => listeners.delete(id)),
        }
      },
    }),
  })
  return {
    listeners,
    get: path => {
      if (path === "public") {
        return {
          next: key => {
            expect(key).toBe("media")
            return chain(copies)
          },
        }
      }
      expect(path).toEqual(["host-pub", "media"])
      return chain(media)
    },
  }
}

describe("MediaImage", () => {
  beforeEach(() => {
    globalThis.URL.createObjectURL = vi.fn(() => "blob:image")
    globalThis.URL.revokeObjectURL = vi.fn()
  })

  it("shows a placeholder until the image is stored, then the image", async () => {
    const media = {}
    const user = createMockUser(media)
    render(<MediaImage user={user} host="host-pub" id="a" alt="photo" />)

    expect(screen.queryByRole("img")).toBeNull()
    expect(document.querySelector(".MuiSkeleton-root")).toBeTruthy()

    media.a = {
      meta: {mimeType: "image/webp", chunkCount: 2},
      chunks: {0: {data: btoa("ab")}, 1: {data: btoa("cd")}},
    }
    await act(async () => {
      await user.listeners.get("a")(media.a.meta)
    })

    expect(screen.getByRole("img")).toHaveAttribute("src", "blob:image")
    expect(screen.getByRole("img")).toHaveAttribute("alt", "photo")
    const blob = URL.createObjectURL.mock.calls[0][0]
    expect(blob.type).toBe("image/webp")
    expect(blob.size).toBe(4)
    // Stops listening once the image is stored.
    expect(user.listeners.has("a")).toBe(false)
  })

  it("shows a broken image when the image failed", async () => {
    const user = createMockUser({b: {meta: {failed: true}}})
    await act(async () => {
      render(<MediaImage user={user} host="host-pub" id="b" alt="photo" />)
    })

    expect(screen.getByTestId("BrokenImageIcon")).toBeTruthy()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })

  it("shows a broken image when a stored chunk can't be read", async () => {
    const meta = {mimeType: "image/webp", chunkCount: 2}
    const user = createMockUser({c: {meta, chunks: {0: {data: btoa("a")}}}})
    await act(async () => {
      render(<MediaImage user={user} host="host-pub" id="c" alt="photo" />)
    })

    expect(screen.getByTestId("BrokenImageIcon")).toBeTruthy()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })

  it("stops listening and revokes the url once nothing shows the image", async () => {
    const pending = createMockUser({})
    const {unmount} = render(
      <MediaImage user={pending} host="host-pub" id="c" alt="" />,
    )
    expect(pending.listeners.has("c")).toBe(true)
    unmount()
    expect(pending.listeners.has("c")).toBe(false)

    const user = createMockUser({
      d: {
        meta: {mimeType: "image/webp", chunkCount: 1},
        chunks: {0: {data: btoa("x")}},
      },
    })
    let view
    await act(async () => {
      view = render(<MediaImage user={user} host="host-pub" id="d" alt="" />)
    })
    view.unmount()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:image")
  })

  it("shows a bookmark's own copy once the host has deleted the image", async () => {
    const key = {epriv: "test-data-key"}
    const copyId = await mediaCopyId(key, "e")
    const meta = {mimeType: "image/webp", chunkCount: 1}
    const copies = {
      [copyId]: {
        meta: await SEA.encrypt(meta, key),
        chunks: {0: await SEA.encrypt(btoa("copy"), key)},
      },
    }
    // Deleted media has meta without a mimeType.
    const user = createMockUser({e: {meta: {mimeType: null}}}, copies)
    render(
      <MediaImage
        user={user}
        host="host-pub"
        id="e"
        alt="copy"
        dataKey={key}
      />,
    )

    await waitFor(() => {
      expect(screen.getByRole("img")).toHaveAttribute("src", "blob:image")
    })
    expect(URL.createObjectURL.mock.calls[0][0].size).toBe(4)
  })

  it("shows a bookmark from the host while the host has the image", async () => {
    const key = {epriv: "test-data-key"}
    const copyId = await mediaCopyId(key, "j")
    const meta = {mimeType: "image/webp", chunkCount: 1}
    const copies = {
      [copyId]: {
        meta: await SEA.encrypt(meta, key),
        chunks: {0: await SEA.encrypt(btoa("copy"), key)},
      },
    }
    const host = {j: {meta, chunks: {0: {data: btoa("host image")}}}}
    const user = createMockUser(host, copies)
    // Copying would fail here, since the mock can't put, and log an error.
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    render(
      <MediaImage
        user={user}
        host="host-pub"
        id="j"
        alt="host"
        dataKey={key}
      />,
    )

    await waitFor(() => expect(screen.getByRole("img")).toBeTruthy())
    expect(URL.createObjectURL.mock.calls[0][0].size).toBe(10)
    // The copy isn't listened to, and isn't made again since it exists.
    expect(user.listeners.has(copyId)).toBe(false)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(errors).not.toHaveBeenCalled()
    errors.mockRestore()
  })

  it("shows a broken image when the host deleted it and there's no copy", async () => {
    const user = createMockUser({f: {meta: {mimeType: null}}})
    await act(async () => {
      render(<MediaImage user={user} host="host-pub" id="f" alt="" />)
    })

    expect(screen.getByTestId("BrokenImageIcon")).toBeTruthy()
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

  it("sizes the placeholder from meta before the image has arrived", async () => {
    // Only one of the two chunks has arrived.
    const meta = {
      mimeType: "image/webp",
      chunkCount: 2,
      width: 300,
      height: 400,
    }
    const chunks = {0: {data: btoa("a")}, 1: reading}
    const user = createMockUser({h: {meta, chunks}})
    await act(async () => {
      render(<MediaImage user={user} host="host-pub" id="h" alt="" />)
    })

    const skeleton = document.querySelector(".MuiSkeleton-root")
    expect(getComputedStyle(skeleton).maxWidth).toBe("300px")
    expect(getComputedStyle(skeleton).aspectRatio).toBe("300/400")
  })

  it("loads stored media and gives the image its size", async () => {
    const meta = {
      mimeType: "image/webp",
      chunkCount: 1,
      width: 640,
      height: 480,
    }
    const user = createMockUser({i: {meta, chunks: {0: {data: btoa("x")}}}})
    await act(async () => {
      render(<MediaImage user={user} host="host-pub" id="i" alt="photo" />)
    })

    const img = screen.getByRole("img")
    expect(img).toHaveAttribute("width", "640")
    expect(img).toHaveAttribute("height", "480")
    // Stored media doesn't need a listener.
    expect(user.listeners.has("i")).toBe(false)
  })
})
