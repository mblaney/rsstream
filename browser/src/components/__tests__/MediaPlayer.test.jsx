import {describe, it, expect, beforeEach, afterEach, vi} from "vitest"
import {act, fireEvent, render, screen, waitFor} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import SEA from "@mblaney/holster/src/sea.js"
import MediaPlayer from "../MediaPlayer"
import {formatTime} from "../../utils/usePlayback"

const key = {epriv: "test-data-key"}

// The host's media by id, and the account's tracks by their hidden id.
function createMockUser(media, tracks = {}) {
  const puts = []
  const get = vi.fn(path => {
    if (path === "public") {
      return {
        next: () => ({
          next: id => ({
            then: resolve => resolve(tracks[id] ?? null),
            put: async value => {
              tracks[id] = value
              puts.push(value)
            },
          }),
        }),
      }
    }
    return {
      next: id => ({
        next: key =>
          key === "chunks"
            ? {
                next: idx => ({
                  then: resolve => resolve(media[id]?.chunks?.[idx] ?? null),
                }),
              }
            : {
                on: (cb, get) => get && cb(media[id]?.meta ?? null),
                off: () => {},
              },
      }),
    }
  })
  return {get, puts}
}

const stored = {
  a: {
    meta: {mimeType: "audio/mpeg", chunkCount: 2},
    chunks: {0: {data: btoa("ab")}, 1: {data: btoa("cd")}},
  },
}

async function trackFor(id, track) {
  const {epriv} = await SEA.work(key.epriv, id, 1)
  return {[epriv]: await SEA.encrypt(track, key)}
}

// jsdom doesn't load media, so a test gives the element its duration.
function loaded(element, duration) {
  Object.defineProperty(element, "duration", {value: duration})
  fireEvent.loadedMetadata(element)
}

describe("MediaPlayer", () => {
  beforeEach(() => {
    globalThis.URL.createObjectURL = vi.fn(() => "blob:media")
    globalThis.URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it("formats times", () => {
    expect(formatTime(754)).toBe("12:34")
    expect(formatTime(3725)).toBe("1:02:05")
  })

  it("loads audio once play is pressed, then plays it", async () => {
    const user = createMockUser(stored)
    const {container} = render(
      <MediaPlayer user={user} host="host-pub" id="a" kind="audio" />,
    )

    // Only its meta is read, to show whether it's playable.
    await screen.findByRole("button", {name: "Play audio"})
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole("button", {name: "Play audio"}))

    await waitFor(() => {
      expect(container.querySelector("audio")).toHaveAttribute(
        "src",
        "blob:media",
      )
    })
    const blob = URL.createObjectURL.mock.calls[0][0]
    expect(blob.type).toBe("audio/mpeg")
    expect(blob.size).toBe(4)
  })

  it("says when the media isn't available", async () => {
    const user = createMockUser({v: {meta: {failed: true}}})
    render(<MediaPlayer user={user} host="host-pub" id="v" kind="video" />)

    expect(await screen.findByText("This video isn't available.")).toBeTruthy()
    expect(screen.queryByRole("button", {name: "Play video"})).toBeNull()
  })

  it("says when the media is still being stored", async () => {
    const user = createMockUser({})
    render(<MediaPlayer user={user} host="host-pub" id="v" kind="audio" />)

    expect(
      await screen.findByText("This audio is still being stored."),
    ).toBeTruthy()
    expect(screen.queryByRole("button", {name: "Play audio"})).toBeNull()
  })

  it("resumes from the reader's track", async () => {
    const tracks = await trackFor("a", {time: 754, duration: 3000})
    const user = createMockUser(stored, tracks)
    const {container} = render(
      <MediaPlayer
        user={user}
        host="host-pub"
        id="a"
        kind="audio"
        dataKey={key}
      />,
    )

    const resume = await screen.findByRole("button", {
      name: "Resume from 12:34",
    })
    await userEvent.click(resume)
    await waitFor(() => expect(container.querySelector("audio")).toBeTruthy())
    const audio = container.querySelector("audio")
    loaded(audio, 3000)

    expect(audio.currentTime).toBe(754)
  })

  it("offers to play again from the end", async () => {
    const tracks = await trackFor("a", {time: 3000, duration: 3000})
    const user = createMockUser(stored, tracks)
    render(
      <MediaPlayer
        user={user}
        host="host-pub"
        id="a"
        kind="audio"
        dataKey={key}
      />,
    )

    expect(await screen.findByRole("button", {name: "Play again"})).toBeTruthy()
  })

  it("skips, changes speed and saves the track when paused", async () => {
    const user = createMockUser(stored)
    const {container} = render(
      <MediaPlayer
        user={user}
        host="host-pub"
        id="a"
        kind="audio"
        dataKey={key}
      />,
    )
    await userEvent.click(screen.getByRole("button", {name: "Play audio"}))
    await waitFor(() => expect(container.querySelector("audio")).toBeTruthy())
    const audio = container.querySelector("audio")
    loaded(audio, 600)

    const forward = screen.getByRole("button", {name: "Forward 30 seconds"})
    await userEvent.click(forward)
    await userEvent.click(forward)
    await userEvent.click(screen.getByRole("button", {name: "Back 15 seconds"}))
    expect(audio.currentTime).toBe(45)

    const speed = screen.getByRole("button", {name: "Playback speed"})
    expect(speed).toHaveTextContent("1×")
    await userEvent.click(speed)
    expect(speed).toHaveTextContent("1.25×")
    expect(audio.playbackRate).toBe(1.25)
    expect(localStorage.getItem("playbackRate")).toBe("1.25")

    await act(async () => {
      fireEvent.pause(audio)
    })
    await waitFor(() => expect(user.puts.length).toBeGreaterThan(0))
    const saved = await SEA.decrypt(user.puts.at(-1), key)
    expect(saved).toMatchObject({time: 45, duration: 600})
    expect(saved.played).toBeUndefined()
  })

  it("pauses another player and takes the media controls when it plays", async () => {
    const setActionHandler = vi.fn()
    navigator.mediaSession = {setActionHandler, playbackState: "none"}
    globalThis.MediaMetadata = class {
      constructor(init) {
        Object.assign(this, init)
      }
    }
    const user = createMockUser({...stored, b: stored.a})
    const info = {title: "Episode", artist: "A podcast", artwork: "art.png"}
    const player = id => (
      <MediaPlayer
        user={user}
        host="host-pub"
        id={id}
        kind="audio"
        info={info}
      />
    )
    const {container} = render(
      <>
        {player("a")}
        {player("b")}
      </>,
    )
    for (const button of screen.getAllByRole("button", {name: "Play audio"})) {
      await userEvent.click(button)
    }
    await waitFor(() => {
      expect(container.querySelectorAll("audio")).toHaveLength(2)
    })
    const [first, second] = container.querySelectorAll("audio")

    fireEvent.play(first)
    expect(navigator.mediaSession.metadata.title).toBe("Episode")
    expect(navigator.mediaSession.playbackState).toBe("playing")
    expect(setActionHandler).toHaveBeenCalledWith(
      "seekforward",
      expect.any(Function),
    )

    fireEvent.play(second)
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled()
    expect(HTMLMediaElement.prototype.pause.mock.contexts).toContain(first)

    delete navigator.mediaSession
    delete globalThis.MediaMetadata
  })
})
