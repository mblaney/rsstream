import {describe, it, expect, beforeAll} from "vitest"
import SEA from "@mblaney/holster/src/sea.js"
import {createTestUser} from "../../__tests__/setup"
import {
  convertBookmarks,
  itemMediaIds,
  readFeeds,
  saveFeed,
  removeFeed,
  readGroup,
  groupData,
  readBookmarks,
  saveBookmark,
  saveBookmarkMedia,
  removeBookmark,
} from "../userData.js"

const key = {epriv: "test-data-key"}
const feedUrl = "https://private.example.com/feed"

describe("userData", () => {
  let user
  // Bookmarks with their media nodes.
  const bookmarks = () =>
    new Promise(resolve => {
      const once = entries => {
        user.get("public").next("bookmarks").off(once)
        resolve(entries)
      }
      user.get("public").next("bookmarks").on(once, true, {nested: true})
    })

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

  it("saves a bookmark with the host's media, and removes it", async () => {
    // The test user stores media the same way the host does.
    const host = user.is.pub
    const bytes = new Uint8Array([1, 2, 3])
    await user
      .get("media")
      .next("photo")
      .next("meta")
      .put({mimeType: "image/webp", width: 2, blob: bytes})
    const guid = "https://example.com/post/1"
    const content = '<img data-media-id="photo"><img data-media-id="later">'
    await saveBookmark(user, host, {guid, title: "A post", content})

    let entries = await bookmarks()
    const saved = readBookmarks(entries)[guid]
    expect(saved.title).toBe("A post")
    expect(saved.media.photo.width).toBe(2)
    expect(saved.media.photo.blob["#"]).toMatch(/^&/)
    expect(saved.media.later).toBeUndefined()
    expect(
      await user
        .get("public")
        .next("bookmarks")
        .next(guid)
        .next("media")
        .next("photo")
        .next("blob")
        .read(),
    ).toEqual(bytes)

    await saveBookmarkMedia(user, guid, "later", {mimeType: "image/webp"})
    entries = await bookmarks()
    expect(readBookmarks(entries)[guid].media.later.mimeType).toBe("image/webp")

    await removeBookmark(user, guid)
    expect(readBookmarks(await bookmarks())).toEqual({})
  })

  it("converts encrypted and JSON bookmarks, and removes media copies", async () => {
    const host = user.is.pub
    const encrypted = await SEA.encrypt(
      {guid: "enc-guid", title: "Secret"},
      key,
    )
    await user.get("public").next("bookmarks").next("hidden-id").put(encrypted)
    await user
      .get("public")
      .next("bookmarks")
      .next("json-guid")
      .put(JSON.stringify({guid: "json-guid", title: "Old"}))
    await user.get("public").next("media").next("copy").put({meta: "x"})

    await convertBookmarks(user, host, await bookmarks(), key)

    const entries = await bookmarks()
    expect(entries["hidden-id"]).toBe(null)
    const converted = readBookmarks(entries)
    expect(converted["enc-guid"].title).toBe("Secret")
    expect(converted["json-guid"].title).toBe("Old")
    expect(await user.get("public").next("media")).toBe(null)

    await removeBookmark(user, "enc-guid")
    await removeBookmark(user, "json-guid")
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
})
