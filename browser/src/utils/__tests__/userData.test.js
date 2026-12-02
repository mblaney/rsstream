import {describe, it, expect, beforeAll} from "vitest"
import SEA from "@mblaney/holster/src/sea.js"
import {createTestUser} from "../../__tests__/setup"
import {
  chunkData,
  copyMedia,
  itemMediaIds,
  mediaCopyId,
  removeMediaCopy,
  readFeeds,
  saveFeed,
  removeFeed,
  readGroup,
  groupData,
  readBookmarks,
  saveBookmark,
  removeBookmark,
} from "../userData.js"

const key = {epriv: "test-data-key"}
const feedUrl = "https://private.example.com/feed"

describe("userData", () => {
  let user

  beforeAll(async () => {
    user = await createTestUser()
  })

  it("saves a subscription without the url being readable", async () => {
    await saveFeed(user, key, feedUrl, {results: {"https://x.example": "X"}})

    const entries = await user.get("public").next("feeds")
    expect(JSON.stringify(entries)).not.toContain("private.example.com")
    const feeds = await readFeeds(entries, key)
    expect(feeds[feedUrl]).toEqual({
      url: feedUrl,
      results: {"https://x.example": "X"},
    })
    // Another key can't read it.
    expect(await readFeeds(entries, {epriv: "other-key"})).toEqual({})
  })

  it("keys a subscription by the same id each time, which differs by key", async () => {
    const before = Object.keys(await user.get("public").next("feeds"))
    await saveFeed(user, key, feedUrl)
    expect(Object.keys(await user.get("public").next("feeds"))).toEqual(before)

    await saveFeed(user, {epriv: "other-key"}, feedUrl)
    const after = Object.keys(await user.get("public").next("feeds"))
    expect(after.length).toBe(before.length + 1)
    await removeFeed(user, {epriv: "other-key"}, feedUrl)
  })

  it("removes a subscription", async () => {
    await removeFeed(user, key, feedUrl)

    const entries = await user.get("public").next("feeds")
    expect(await readFeeds(entries, key)).toEqual({})
    // Removing doesn't leave the url behind as a key.
    expect(JSON.stringify(entries)).not.toContain("private.example.com")
  })

  it("reads old plain subscriptions and converts them when saved", async () => {
    const oldUrl = "https://old.example.com/feed"
    await user.get("public").next("feeds").next(oldUrl).put({title: "Old"})
    const removedUrl = "https://removed.example.com/feed"
    await user.get("public").next("feeds").next(removedUrl).put({title: ""})

    let feeds = await readFeeds(await user.get("public").next("feeds"), key)
    expect(Object.keys(feeds)).toEqual([oldUrl])

    await saveFeed(user, key, oldUrl)
    const entries = await user.get("public").next("feeds")
    expect(entries[oldUrl]).toBe(null)
    feeds = await readFeeds(entries, key)
    expect(feeds[oldUrl]).toEqual({url: oldUrl})
  })

  it("encrypts a group's name, feeds and preview", async () => {
    const data = await groupData(
      {
        name: "Private Group",
        feeds: [feedUrl],
        text: "Latest item",
        author: "Someone",
        count: 2,
        showCount: true,
      },
      key,
    )
    const raw = JSON.stringify(data)
    expect(raw).not.toContain("Private Group")
    expect(raw).not.toContain("private.example.com")
    expect(raw).not.toContain("Latest item")
    expect(data.count).toBe(2)

    await user.get("public").next("groups").next("g1").put(data)
    const group = await readGroup(
      await user.get("public").next("groups").next("g1"),
      key,
    )
    expect(group).toMatchObject({
      name: "Private Group",
      feeds: {[feedUrl]: true},
      text: "Latest item",
      author: "Someone",
      count: 2,
      showCount: true,
    })
  })

  it("reads an old plain group as it is", async () => {
    const old = {name: "Old Group", count: 1, text: "Hi", author: "A"}
    expect(await readGroup(old, key)).toEqual(old)
  })

  it("only encrypts the preview when a name isn't given", async () => {
    const data = await groupData({text: "New", author: "B", count: 1}, key)
    expect(data.private).toBeUndefined()
    expect(data.name).toBeUndefined()
    expect(data.preview).toBeTruthy()
    expect(data.text).toBe(null)
  })

  it("saves and removes bookmarks, converting old plain ones", async () => {
    const guid = "https://private.example.com/post/1"
    await saveBookmark(user, key, {guid, title: "A post"})

    let entries = await user.get("public").next("bookmarks")
    expect(JSON.stringify(entries)).not.toContain("private.example.com")
    expect((await readBookmarks(entries, key))[guid].title).toBe("A post")

    const oldGuid = "old-guid"
    await user
      .get("public")
      .next("bookmarks")
      .next(oldGuid)
      .put(JSON.stringify({guid: oldGuid, title: "Old post"}))
    entries = await user.get("public").next("bookmarks")
    expect((await readBookmarks(entries, key))[oldGuid].title).toBe("Old post")

    await removeBookmark(user, key, guid)
    await removeBookmark(user, key, oldGuid)
    entries = await user.get("public").next("bookmarks")
    expect(await readBookmarks(entries, key)).toEqual({})
  })

  it("finds the media a shown item uses, by type", () => {
    const item = {
      content:
        '<img data-media-id="a"><p>text</p><video data-media-id="v" ' +
        'data-poster-id="p"></video><audio><source data-media-id="s"></audio>',
      enclosure: {
        photo: [
          {id: "a", alt: ""},
          {id: "c", alt: ""},
        ],
        audio: ["episode", "https://e.com/a.mp3"],
        video: ["clip"],
      },
    }
    expect(itemMediaIds(item)).toEqual({
      image: ["a", "p", "c"],
      audioVideo: ["v", "s", "episode", "clip"],
    })
    // Old bookmarks have links instead of ids.
    const old = {enclosure: {photo: [{link: "https://e.com"}]}}
    expect(itemMediaIds(old)).toEqual({image: [], audioVideo: []})
  })

  it("finds the media a stored item uses", () => {
    const item = {
      enclosure: {
        photo: {photo: "alt", "https://e.com/a.jpg": ""},
        audio: {episode: true, "https://e.com/a.mp3": true},
      },
    }
    expect(itemMediaIds(item)).toEqual({
      image: ["photo"],
      audioVideo: ["episode"],
    })
  })

  it("copies the host's media for a bookmark, encrypted", async () => {
    // The test user stores media the same way the host does.
    const host = user.is.pub
    const id = "media-id"
    await user.get("media").next(id).next("chunks").next(0).put({data: "AAAA"})
    await user.get("media").next(id).next("chunks").next(1).put({data: "BBBB"})
    const meta = {mimeType: "image/webp", size: 6, chunkCount: 2}
    await user.get("media").next(id).next("meta").put(meta)

    expect(await copyMedia(user, host, key, id)).toBe(true)

    const copyId = await mediaCopyId(key, id)
    expect(copyId).not.toBe(id)
    const copy = await user.get("public").next("media").next(copyId)
    expect(JSON.stringify(copy)).not.toContain("AAAA")
    expect(JSON.stringify(copy)).not.toContain("image/webp")
    expect(await SEA.decrypt(copy.meta, key)).toEqual(meta)
    const chunks = []
    for (const chunk of chunkData(copy.chunks)) {
      chunks.push(await SEA.decrypt(chunk, key))
    }
    expect(chunks).toEqual(["AAAA", "BBBB"])

    await removeMediaCopy(user, key, id)
    const removed = await user.get("public").next("media").next(copyId)
    expect(removed?.meta?.ct ?? null).toBe(null)
    expect(chunkData(removed?.chunks).some(chunk => chunk?.ct)).toBe(false)
  })

  it("doesn't copy media the host hasn't stored", async () => {
    const host = user.is.pub
    await user.get("media").next("failed-id").next("meta").put({failed: true})
    expect(await copyMedia(user, host, key, "failed-id")).toBe(false)
  })
})
