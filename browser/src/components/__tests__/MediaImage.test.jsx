import {describe, it, expect, beforeEach, vi} from "vitest"
import {act, render, screen, waitFor} from "@testing-library/react"
import SEA from "@mblaney/holster/src/sea.js"
import MediaImage from "../MediaImage"
import {mediaCopyId} from "../../utils/userData.js"

// The host's media and a bookmark's copies by id, with meta listeners that
// can be fired from a test.
function createMockUser(media, copies = {}) {
  const listeners = new Map()
  const chain = nodes => ({
    next: id => ({
      next: key => {
        if (key === "chunks") {
          // Awaiting the chain gives the chunks read.
          return {then: resolve => resolve(nodes[id]?.chunks ?? null)}
        }
        return {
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

  it("shows a broken image when the host deleted it and there's no copy", async () => {
    const user = createMockUser({f: {meta: {mimeType: null}}})
    await act(async () => {
      render(<MediaImage user={user} host="host-pub" id="f" alt="" />)
    })

    expect(screen.getByTestId("BrokenImageIcon")).toBeTruthy()
  })
})
