import assert from "node:assert/strict"
import fs from "node:fs/promises"
import path from "node:path"
import {describe, mock, test} from "node:test"
import sharp from "sharp"
import {itemPath, processCleanupForDay} from "../items.js"
import {
  mediaId,
  queueMedia,
  releaseMedia,
  rewriteImages,
  startMedia,
} from "../media.js"
import {startHolster, startServer} from "./helpers.js"

const png = await sharp({
  create: {width: 1600, height: 1200, channels: 3, background: "#336699"},
})
  .png()
  .toBuffer()

// Waits for check to return a value, polling until timeout.
async function waitFor(check, timeout = 10000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const value = await check()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error("timed out")
}

describe("rewriteImages", () => {
  test("points content images at media ids", () => {
    const data = {
      content:
        '<p><img src="https://e.com/a.jpg?x=1&amp;y=2" srcset="https://e.com/a2.jpg 2x" alt="a">' +
        "<img alt='b' src='http://e.com/b.png'/></p>",
    }
    const sources = rewriteImages(data)

    const a = mediaId("https://e.com/a.jpg?x=1&y=2")
    const b = mediaId("http://e.com/b.png")
    assert.equal(
      data.content,
      `<p><img data-media-id="${a}" alt="a"><img alt='b' data-media-id="${b}"/></p>`,
    )
    assert.deepEqual(
      [...sources],
      [
        [a, "https://e.com/a.jpg?x=1&y=2"],
        [b, "http://e.com/b.png"],
      ],
    )
  })

  test("leaves images that aren't fetched over http alone", () => {
    const content =
      '<img src="data:image/png;base64,AA"><img data-src="https://e.com/c.jpg"><img alt="none">'
    const data = {content}
    assert.equal(rewriteImages(data).size, 0)
    assert.equal(data.content, content)
  })

  test("keys enclosure photos by media id", () => {
    const data = {
      content: '<img src="https://e.com/p.jpg">',
      enclosure: {
        photo: {"https://e.com/p.jpg": "photo", "ftp://e.com/q.jpg": ""},
        audio: {"https://e.com/a.mp3": true},
      },
    }
    const sources = rewriteImages(data)

    const p = mediaId("https://e.com/p.jpg")
    assert.deepEqual(data.enclosure, {
      photo: {[p]: "photo"},
      audio: {"https://e.com/a.mp3": true},
    })
    // The same image in the content and an enclosure is fetched once.
    assert.deepEqual([...sources], [[p, "https://e.com/p.jpg"]])
  })
})

describe("media queue", async () => {
  const {user, dir} = await startHolster("host")
  const hits = {}
  let failures = 1
  const base = await startServer((req, res) => {
    hits[req.url] = (hits[req.url] ?? 0) + 1
    if (req.url.startsWith("/ok")) return res.end(png)
    if (req.url === "/missing.jpg") return res.writeHead(404).end()
    if (req.url === "/retry.jpg") {
      if (failures-- > 0) {
        // Only the retry's timer is mocked, holster's own timers stay real.
        mock.timers.enable({apis: ["setTimeout"]})
        return res.writeHead(503).end()
      }
      return res.end(png)
    }
    res.end("not an image")
  })
  const meta = id => user.get("media").next(id).next("meta")
  const file = path.join(dir, ".media.json")
  const saved = async () => JSON.parse(await fs.readFile(file, "utf8"))
  // Waits for the file to show id stored and no longer queued.
  const savedAsStored = id =>
    waitFor(async () => {
      const data = await saved()
      return data.stored[id] && !data.queue[id]
    })
  // Queues the images an item uses, and returns their ids.
  const queue = async (item, ...srcs) => {
    await queueMedia(user, item, new Map(srcs.map(s => [mediaId(s), s])))
    return srcs.map(mediaId)
  }
  // Checks that media was deleted from holster and the file.
  const deleted = async id => {
    const data = await saved()
    if (data.stored[id] || data.queue[id]) return false

    const chunks = await user.get("media").next(id).next("chunks")
    return !(await meta(id))?.mimeType && !chunks?.[0]?.data
  }

  await startMedia(user, file)

  test("stores a resized image and removes it from the queue", async () => {
    const [id] = await queue("item-ok", `${base}/ok.png`)

    const stored = await waitFor(() => meta(id))
    assert.equal(stored.mimeType, "image/webp")
    const chunks = await user.get("media").next(id).next("chunks")
    const data = Buffer.from(
      Object.keys(chunks)
        .sort((a, b) => a - b)
        .map(idx => chunks[idx].data)
        .join(""),
      "base64",
    )
    assert.equal(data.length, stored.size)
    const info = await sharp(data).metadata()
    assert.equal(info.format, "webp")
    assert.equal(info.width, 800)
    assert.equal(info.height, 600)
    await savedAsStored(id)
  })

  test("doesn't fetch an image again once it's queued or stored", async () => {
    const src = `${base}/ok-twice.png`
    const [[id]] = await Promise.all([
      queue("item-twice-1", src),
      queue("item-twice-2", src),
    ])
    await waitFor(() => meta(id))
    await queue("item-twice-3", src)
    await new Promise(resolve => setTimeout(resolve, 200))
    assert.equal(hits["/ok-twice.png"], 1)
  })

  test("marks images that can't be stored as failed without retrying", async () => {
    for (const name of ["missing.jpg", "text.jpg"]) {
      const [id] = await queue(`item-${name}`, `${base}/${name}`)

      assert.deepEqual(await waitFor(() => meta(id)), {failed: true})
      await savedAsStored(id)
      assert.equal(hits[`/${name}`], 1)
    }
  })

  test("saves every change from a burst of items", async () => {
    const ids = await Promise.all(
      [1, 2, 3, 4, 5].map(n =>
        queue(`item-burst-${n}`, `${base}/burst-${n}.jpg`),
      ),
    )
    for (const [id] of ids) await savedAsStored(id)
  })

  test("retries an image after a server error", async t => {
    t.after(() => mock.timers.reset())
    const src = `${base}/retry.jpg`
    const [id] = await queue("item-retry", src)

    // Wait for the failed request, which enables the mocked timers.
    while (!hits["/retry.jpg"]) await new Promise(r => setImmediate(r))
    for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r))
    assert.equal((await saved()).queue[id], src, "kept in the queue")

    mock.timers.tick(5 * 60000)
    mock.timers.reset()
    await waitFor(() => meta(id))
    assert.equal((await meta(id)).mimeType, "image/webp")
    assert.equal(hits["/retry.jpg"], 2)
    await savedAsStored(id)
  })

  test("keeps media until no items use it", async () => {
    const src = `${base}/ok-shared.png`
    const [id] = await queue("item-shared-1", src)
    await queue("item-shared-2", src)
    await savedAsStored(id)

    await releaseMedia(user, "item-shared-1")
    assert.equal(await deleted(id), false)
    assert.ok((await meta(id)).mimeType)

    await releaseMedia(user, "item-shared-2")
    assert.ok(await deleted(id))
    assert.equal((await saved()).items["item-shared-2"], undefined)
  })

  test("releases media an updated item no longer uses", async () => {
    const kept = `${base}/ok-kept.png`
    const dropped = `${base}/ok-dropped.png`
    const [keptId, droppedId] = await queue("item-updated", kept, dropped)
    await savedAsStored(keptId)
    await savedAsStored(droppedId)

    await queue("item-updated", kept)
    assert.ok(await deleted(droppedId))
    assert.equal(await deleted(keptId), false)
    assert.deepEqual((await saved()).items["item-updated"], [keptId])
  })

  test("releases media when the day cleanup removes its item", async () => {
    const url = "https://e.com/feed"
    const dayKey = Date.UTC(2026, 0, 1)
    await user.get("remove").next(dayKey).put({guid: "g", url}, true)
    const [id] = await queue(itemPath(url, dayKey, "g"), `${base}/ok-day.png`)
    await savedAsStored(id)

    await processCleanupForDay(user, dayKey)
    assert.ok(await deleted(id))
  })

  test("carries on with the saved queue", async () => {
    const src = `${base}/ok-saved.png`
    const id = mediaId(src)
    // As left by a server that stopped before processing it.
    const data = await saved()
    data.queue[id] = src
    data.items["item-saved"] = [id]
    await fs.writeFile(file, JSON.stringify(data))
    await startMedia(user, file)

    await waitFor(() => meta(id))
    await savedAsStored(id)
  })
})
