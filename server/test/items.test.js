import assert from "node:assert/strict"
import fs from "node:fs/promises"
import path from "node:path"
import {describe, test} from "node:test"
import {
  ITEM_LIMIT,
  createContentHash,
  day,
  itemPath,
  itemStored,
  mapCategory,
  mapEnclosure,
  removeFeedItems,
  startItems,
} from "../items.js"
import {mediaId, queueMedia, startMedia} from "../media.js"
import {startHolster, startServer} from "./helpers.js"

describe("item data", () => {
  test("maps enclosures sent by Dobrado", () => {
    assert.equal(mapEnclosure(null), null)
    assert.equal(mapEnclosure({photo: [], audio: [""]}), null)
    assert.deepEqual(
      mapEnclosure({
        photo: [{link: "https://e.com/p.jpg", alt: "p"}, {link: ""}],
        audio: ["https://e.com/a.mp3"],
        video: ["https://e.com/v.mp4"],
      }),
      {
        photo: {"https://e.com/p.jpg": "p"},
        audio: {"https://e.com/a.mp3": true},
        video: {"https://e.com/v.mp4": true},
      },
    )
  })

  test("maps categories sent by Dobrado", () => {
    assert.equal(mapCategory([]), null)
    assert.equal(mapCategory([""]), null)
    assert.deepEqual(mapCategory(["news", "", "tech"]), {
      news: true,
      tech: true,
    })
  })

  test("groups timestamps by UTC day", () => {
    const start = Date.UTC(2026, 10, 30)
    assert.equal(day(start), start)
    assert.equal(day(start + 86399999), start)
    assert.equal(day(String(start + 1000)), start)
  })

  test("hashes the content that's shown", () => {
    const item = {title: "t", content: "c", author: "a", permalink: "p"}
    const hash = createContentHash(item)
    assert.equal(createContentHash({...item, guid: "other"}), hash)
    assert.notEqual(createContentHash({...item, content: "changed"}), hash)
  })
})

describe("item limit", async () => {
  const {user, dir} = await startHolster("host")
  const itemsFile = path.join(dir, ".items.json")
  const mediaFile = path.join(dir, ".media.json")
  await startItems(itemsFile)
  await startMedia(user, mediaFile)
  // Media addresses that fail straight away, which still counts as stored.
  const base = await startServer((req, res) => res.writeHead(404).end())

  const day1 = Date.UTC(2026, 0, 1)
  const day2 = Date.UTC(2026, 0, 2)
  const day3 = Date.UTC(2026, 0, 3)
  const guids = (prefix, count) =>
    Array.from({length: count}, (_, i) => `${prefix}-${i}`)
  const feedDays = async url => {
    const days = await user.get("feedDays").next(url)
    return Object.fromEntries(
      Object.entries(days ?? {}).filter(([, count]) => count),
    )
  }
  const dayItems = (url, dayKey) => user.get("feedItems").next(url).next(dayKey)
  const saved = async file => JSON.parse(await fs.readFile(file, "utf8"))

  // Stores items the same way /private/add-item does.
  async function store(url, dayKey, items) {
    for (const guid of items) {
      await user
        .get("feedItems")
        .next(url)
        .next(dayKey)
        .next(guid)
        .put(JSON.stringify({guid, url}))
      await itemStored(user, url, dayKey)
    }
  }

  test("counts a feed's items on each day", async () => {
    const url = "https://count.com/feed"
    await store(url, day1, ["a", "b", "c"])
    // An item that's sent again isn't counted twice.
    await store(url, day1, ["b"])
    await store(url, day2, ["d"])

    assert.deepEqual(await feedDays(url), {[day1]: 3, [day2]: 1})
    assert.deepEqual((await saved(itemsFile))[url], {[day1]: 3, [day2]: 1})
  })

  test("removes a feed's oldest days, and their media, over the limit", async () => {
    const url = "https://limit.com/feed"
    const src = `${base}/old.jpg`
    const oldItem = itemPath(url, day1, "old-0")
    const sources = new Map([[mediaId(src), {src, type: "image"}]])
    await queueMedia(user, oldItem, sources)
    await store(url, day1, guids("old", 50))
    await store(url, day2, guids("middle", 60))
    assert.ok((await saved(mediaFile)).items[oldItem])

    // The newest two days have 110 items, which is enough without the oldest.
    await store(url, day3, guids("new", 50))

    assert.deepEqual(await feedDays(url), {[day2]: 60, [day3]: 50})
    const removed = await dayItems(url, day1)
    assert.equal(removed?.["old-0"] ?? null, null)
    assert.ok((await dayItems(url, day2))["middle-0"])
    assert.equal((await saved(mediaFile)).items[oldItem], undefined)
    assert.equal((await saved(itemsFile))[url][day1], undefined)
  })

  test("keeps the newest day however many items it has", async () => {
    const url = "https://busy.com/feed"
    await store(url, day1, ["yesterday"])
    await store(url, day2, guids("today", ITEM_LIMIT + 5))

    assert.deepEqual(await feedDays(url), {[day2]: ITEM_LIMIT + 5})
  })

  test("removes all of a removed feed's items", async () => {
    const url = "https://removed.com/feed"
    await store(url, day1, ["a"])
    await store(url, day2, ["b"])

    await removeFeedItems(user, url)

    assert.deepEqual(await feedDays(url), {})
    assert.equal((await dayItems(url, day2))?.b ?? null, null)
    assert.equal((await saved(itemsFile))[url], undefined)
  })

  test("loads the counts again after a restart", async () => {
    const url = "https://count.com/feed"
    await startItems(itemsFile)
    await store(url, day2, ["e"])

    assert.deepEqual((await saved(itemsFile))[url], {[day1]: 3, [day2]: 2})
  })
})
