import {describe, it, expect} from "vitest"
import {renderHook, waitFor} from "@testing-library/react"
import {preloadItems, usePreloadFailed} from "../preloadMedia.js"

const MB = 1024 * 1024

// The host's files by media id, recording the order they're checked and each
// range read.
function createMockUser(media) {
  const checks = []
  const ranges = []
  const get = () => ({
    next: id => ({
      next: () => ({
        next: () => ({
          progress: async () => {
            checks.push(id)
            return media[id]?.progress ?? null
          },
          then: resolve => resolve(media[id] ? {size: media[id].size} : null),
          read: async (start, end) => {
            ranges.push([id, start, end])
            return end <= (media[id]?.readable ?? media[id]?.size ?? 0)
              ? new Uint8Array(end - start)
              : null
          },
        }),
      }),
    }),
  })
  return {get, checks, ranges}
}

const stored = (size = 10) => ({progress: 0, size})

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

    await waitFor(() => expect(user.checks).toHaveLength(4))
    expect(user.checks).toEqual([
      "newImage",
      "oldImage",
      "newAudio",
      "oldAudio",
    ])
  })

  it("reads a file 1MB at a time, and skips one that's stored", async () => {
    const user = createMockUser({
      large: stored(2.5 * MB),
      done: {progress: 100, size: 10},
    })
    preloadItems(user, "host-pub", [
      {
        timestamp: 1,
        content: '<img data-media-id="large"><img data-media-id="done">',
      },
    ])

    await waitFor(() => expect(user.checks).toContain("done"))
    expect(user.ranges).toEqual([
      ["large", 0, MB],
      ["large", MB, 2 * MB],
      ["large", 2 * MB, 2.5 * MB],
    ])
  })

  it("reports stored media that can't be read", async () => {
    const user = createMockUser({
      broken: {progress: 0, size: 2 * MB, readable: MB},
      whole: stored(),
    })
    const broken = renderHook(() => usePreloadFailed("broken"))
    const whole = renderHook(() => usePreloadFailed("whole"))

    preloadItems(user, "host-pub", [
      {
        timestamp: 1,
        content: '<img data-media-id="broken"><img data-media-id="whole">',
      },
    ])

    await waitFor(() => expect(broken.result.current).toBe(true))
    await waitFor(() => expect(user.checks).toContain("whole"))
    expect(whole.result.current).toBe(false)
  })
})
