import {describe, it, expect} from "vitest"
import {renderHook, waitFor} from "@testing-library/react"
import {preloadItems, usePreloadFailed} from "../preloadMedia.js"

// The host's media by id, recording the order each file's meta is read.
function createMockUser(media) {
  const reads = []
  const get = () => ({
    next: id => ({
      next: key => {
        if (key === "meta") {
          return {
            then: resolve => {
              reads.push(id)
              resolve(media[id]?.meta ?? null)
            },
          }
        }
        return {
          next: idx => ({
            then: resolve => resolve(media[id]?.chunks?.[idx] ?? null),
          }),
        }
      },
    }),
  })
  return {get, reads}
}

const stored = (chunks = 1) => ({
  meta: {mimeType: "image/webp", chunkCount: chunks},
  chunks: {0: {data: "AA=="}},
})

describe("preloadItems", () => {
  it("reads images before audio and video, newest items first", async () => {
    const user = createMockUser({
      oldImage: stored(),
      newImage: stored(),
      oldAudio: stored(),
      newAudio: stored(),
    })
    preloadItems(user, "host-pub", [
      {
        timestamp: 1,
        content: '<img data-media-id="oldImage">',
        enclosure: {audio: {oldAudio: true}},
      },
      {
        timestamp: 2,
        content: '<img data-media-id="newImage">',
        enclosure: {audio: {newAudio: true}},
      },
    ])

    await waitFor(() => expect(user.reads).toHaveLength(4))
    expect(user.reads).toEqual(["newImage", "oldImage", "newAudio", "oldAudio"])
  })

  it("reports stored media with a chunk that can't be read", async () => {
    const user = createMockUser({broken: stored(2), whole: stored()})
    const broken = renderHook(() => usePreloadFailed("broken"))
    const whole = renderHook(() => usePreloadFailed("whole"))

    preloadItems(user, "host-pub", [
      {
        timestamp: 1,
        content: '<img data-media-id="broken"><img data-media-id="whole">',
      },
    ])

    await waitFor(() => expect(broken.result.current).toBe(true))
    expect(whole.result.current).toBe(false)
  })
})
