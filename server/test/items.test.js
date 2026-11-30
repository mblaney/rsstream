import assert from "node:assert/strict"
import {describe, test} from "node:test"
import {
  createContentHash,
  day,
  mapCategory,
  mapEnclosure,
  processCleanupForDay,
  removeDays,
  scheduleCleanup,
  writeSentinelsForDay,
} from "../items.js"
import {startHolster} from "./helpers.js"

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

describe("item cleanup", async () => {
  const {user} = await startHolster("host")
  const url = "https://e.com/feed"

  // Stores an item the same way /private/add-item does.
  async function addItem(dayKey, guid) {
    await user
      .get("feedItems")
      .next(url)
      .next(dayKey)
      .next(guid)
      .put(JSON.stringify({guid, url}))
    await user.get("remove").next(dayKey).put({guid, url}, true)
  }

  test("removes a day's items and its remove list", async () => {
    const dayKey = Date.UTC(2026, 0, 1)
    await addItem(dayKey, "one")
    await addItem(dayKey, "two")
    assert.ok((await user.get("feedItems").next(url).next(dayKey)).two)

    await processCleanupForDay(user, dayKey)

    const items = await user.get("feedItems").next(url).next(dayKey)
    assert.equal(items?.one ?? null, null)
    assert.equal(items?.two ?? null, null)
    assert.equal(await user.get("remove").next(dayKey), null)
  })

  test("schedules cleanup once for a day", async () => {
    const dayKey = Date.UTC(2026, 0, 2)
    await addItem(dayKey, "three")
    assert.ok((await user.get("feedItems").next(url).next(dayKey)).three)

    scheduleCleanup(user, dayKey + 1000)
    scheduleCleanup(user, dayKey + 2000)
    // Cleanup is debounced by a second.
    await new Promise(resolve => setTimeout(resolve, 1500))

    assert.ok(removeDays.has(dayKey))
    const items = await user.get("feedItems").next(url).next(dayKey)
    assert.equal(items?.three ?? null, null)
  })

  test("writes a sentinel for feeds with no items on a day", async () => {
    const dayKey = Date.UTC(2026, 0, 3)
    const other = "https://f.com/feed"
    await user.get("feeds").put({[url]: {title: "E"}, [other]: {title: "F"}})
    await addItem(dayKey, "four")

    await writeSentinelsForDay(user, dayKey)

    assert.deepEqual(await user.get("feedItems").next(other).next(dayKey), {
      _empty: true,
    })
    const items = await user.get("feedItems").next(url).next(dayKey)
    assert.equal(items._empty, undefined)
    assert.ok(items.four)
  })
})
