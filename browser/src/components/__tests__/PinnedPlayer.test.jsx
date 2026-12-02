import {describe, it, expect, beforeEach, afterEach, vi} from "vitest"
import {fireEvent, render, screen, waitFor} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import SEA from "@mblaney/holster/src/sea.js"
import MediaPlayer from "../MediaPlayer"
import {PlayerProvider} from "../PinnedPlayer"

const key = {epriv: "test-data-key"}
const info = {title: "An episode", artist: "A podcast"}

// The host's media by id, and the account's tracks by their hidden id.
function createMockUser(media, tracks = {}) {
  const puts = []
  const get = path => {
    if (path === "public") {
      return {
        next: () => ({
          next: id => ({
            then: resolve => resolve(tracks[id] ?? null),
            put: async value => puts.push(value),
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
  }
  return {is: {pub: "reader"}, get, puts}
}

const stored = {
  meta: {mimeType: "audio/mpeg", chunkCount: 1},
  chunks: {0: {data: btoa("audio")}},
}

function App({user, kind = "audio", showItem = true, dataKey = key}) {
  return (
    <PlayerProvider user={user} host="host-pub" dataKey={dataKey}>
      {showItem && (
        <MediaPlayer
          user={user}
          host="host-pub"
          id="episode"
          kind={kind}
          dataKey={key}
          info={info}
          itemKey="item-1"
        />
      )}
    </PlayerProvider>
  )
}

describe("PinnedPlayer", () => {
  beforeEach(() => {
    globalThis.URL.createObjectURL = vi.fn(() => "blob:media")
    globalThis.URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it("plays audio in the pinned player, which keeps playing without the item", async () => {
    const user = createMockUser({episode: stored, video: stored})
    const {container, rerender} = render(<App user={user} />)

    await userEvent.click(screen.getByRole("button", {name: "Play audio"}))

    await waitFor(() => expect(container.querySelector("audio")).toBeTruthy())
    const audio = container.querySelector("audio")
    expect(audio.autoplay).toBe(true)
    expect(screen.getByText("An episode")).toBeTruthy()
    expect(screen.getByText("Playing in the player below")).toBeTruthy()

    fireEvent.pause(audio)
    expect(screen.getByText("Paused in the player below")).toBeTruthy()

    // The item can go, for example when another group is opened.
    rerender(<App user={user} showItem={false} />)
    expect(container.querySelector("audio")).toBe(audio)
  })

  it("shows the audio again after a reload, without playing it", async () => {
    localStorage.setItem(
      "playing",
      JSON.stringify({id: "episode", info, itemKey: "item-1"}),
    )
    const user = createMockUser({episode: stored})
    const {container} = render(<App user={user} showItem={false} />)

    await waitFor(() => expect(container.querySelector("audio")).toBeTruthy())
    expect(container.querySelector("audio").autoplay).toBe(false)
    expect(screen.getByText("An episode")).toBeTruthy()
  })

  it("waits for the data key after a reload to resume from the track", async () => {
    localStorage.setItem(
      "playing",
      JSON.stringify({id: "episode", info, itemKey: "item-1"}),
    )
    const {epriv} = await SEA.work(key.epriv, "episode", 1)
    const tracks = {[epriv]: await SEA.encrypt({time: 90, duration: 300}, key)}
    const user = createMockUser({episode: stored}, tracks)
    // The data key isn't ready when the page first renders.
    const {container, rerender} = render(
      <App user={user} showItem={false} dataKey={null} />,
    )
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(container.querySelector("audio")).toBeNull()

    rerender(<App user={user} showItem={false} />)
    await waitFor(() => expect(container.querySelector("audio")).toBeTruthy())
    const audio = container.querySelector("audio")
    Object.defineProperty(audio, "duration", {value: 300})
    fireEvent.loadedMetadata(audio)
    expect(audio.currentTime).toBe(90)
  })

  it("saves the track when the page is hidden", async () => {
    const user = createMockUser({episode: stored})
    const {container} = render(<App user={user} />)
    await userEvent.click(screen.getByRole("button", {name: "Play audio"}))
    await waitFor(() => expect(container.querySelector("audio")).toBeTruthy())
    const audio = container.querySelector("audio")
    Object.defineProperty(audio, "duration", {value: 300})
    fireEvent.play(audio)
    audio.currentTime = 120

    Object.defineProperty(document, "visibilityState", {
      value: "hidden",
      configurable: true,
    })
    document.dispatchEvent(new Event("visibilitychange"))
    delete document.visibilityState

    await waitFor(() => expect(user.puts).toHaveLength(1))
    expect(await SEA.decrypt(user.puts[0], key)).toMatchObject({time: 120})
  })

  it("saves the track and clears the player when it's closed", async () => {
    const user = createMockUser({episode: stored})
    const {container} = render(<App user={user} />)
    await userEvent.click(screen.getByRole("button", {name: "Play audio"}))
    await waitFor(() => expect(container.querySelector("audio")).toBeTruthy())
    const audio = container.querySelector("audio")
    Object.defineProperty(audio, "duration", {value: 300})
    audio.currentTime = 42

    await userEvent.click(screen.getByRole("button", {name: "Close player"}))

    expect(container.querySelector("audio")).toBeNull()
    expect(localStorage.getItem("playing")).toBeNull()
    expect(screen.getByRole("button", {name: "Play audio"})).toBeTruthy()
    await waitFor(() => expect(user.puts).toHaveLength(1))
    expect(await SEA.decrypt(user.puts[0], key)).toMatchObject({
      time: 42,
      duration: 300,
    })
  })

  it("plays video in the item, with picture in picture", async () => {
    document.pictureInPictureEnabled = true
    const user = createMockUser({episode: stored})
    const {container} = render(<App user={user} kind="video" />)

    await userEvent.click(screen.getByRole("button", {name: "Play video"}))

    await waitFor(() => expect(container.querySelector("video")).toBeTruthy())
    expect(screen.queryByRole("button", {name: "Close player"})).toBeNull()
    const video = container.querySelector("video")
    video.requestPictureInPicture = vi.fn(() => Promise.resolve())
    await userEvent.click(
      screen.getByRole("button", {name: "Picture in picture"}),
    )
    expect(video.requestPictureInPicture).toHaveBeenCalled()

    delete document.pictureInPictureEnabled
  })
})
