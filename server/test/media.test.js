import assert from "node:assert/strict"
import crypto from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import {describe, mock, test} from "node:test"
import sharp from "sharp"
import {
  mediaId,
  queueMedia,
  releaseMedia,
  rewriteMedia,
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

const image = src => ({src, type: "image"})
const audioVideo = src => ({src, type: "audioVideo"})

describe("rewriteMedia", () => {
  test("points content images at media ids", () => {
    const data = {
      content:
        '<p><img src="https://e.com/a.jpg?x=1&amp;y=2" srcset="https://e.com/a2.jpg 2x" alt="a">' +
        "<img alt='b' src='http://e.com/b.png'/></p>",
    }
    const sources = rewriteMedia(data)

    const a = mediaId("https://e.com/a.jpg?x=1&y=2")
    const b = mediaId("http://e.com/b.png")
    assert.equal(
      data.content,
      `<p><img data-media-id="${a}" alt="a"><img alt='b' data-media-id="${b}"/></p>`,
    )
    assert.deepEqual(
      [...sources],
      [
        [a, image("https://e.com/a.jpg?x=1&y=2")],
        [b, image("http://e.com/b.png")],
      ],
    )
  })

  test("leaves images that aren't fetched over http alone", () => {
    const content =
      '<img src="data:image/png;base64,AA"><img data-src="https://e.com/c.jpg"><img alt="none">'
    const data = {content}
    assert.equal(rewriteMedia(data).size, 0)
    assert.equal(data.content, content)
  })

  test("uses a picture's img rather than its sources", () => {
    const data = {
      content:
        '<picture><source srcset="https://e.com/p.avif" type="image/avif">' +
        '<SOURCE srcset="https://e.com/p.webp"><img src="https://e.com/p.jpg"></picture>',
    }
    const sources = rewriteMedia(data)

    const p = mediaId("https://e.com/p.jpg")
    assert.equal(data.content, `<picture><img data-media-id="${p}"></picture>`)
    assert.deepEqual([...sources], [[p, image("https://e.com/p.jpg")]])
  })

  test("points audio, video, their sources and posters at media ids", () => {
    const data = {
      content:
        '<audio controls src="https://e.com/a.mp3"></audio>' +
        '<video poster="https://e.com/v.jpg"><source src="https://e.com/v.mp4" type="video/mp4"></video>' +
        '<source src="https://e.com/stray.mp4">',
    }
    const sources = rewriteMedia(data)

    const a = mediaId("https://e.com/a.mp3")
    const v = mediaId("https://e.com/v.mp4")
    const poster = mediaId("https://e.com/v.jpg")
    assert.equal(
      data.content,
      `<audio controls data-media-id="${a}"></audio>` +
        `<video data-poster-id="${poster}"><source data-media-id="${v}" type="video/mp4"></video>` +
        // A source outside audio or video isn't media.
        '<source src="https://e.com/stray.mp4">',
    )
    assert.deepEqual(Object.fromEntries(sources), {
      [a]: audioVideo("https://e.com/a.mp3"),
      [poster]: image("https://e.com/v.jpg"),
      [v]: audioVideo("https://e.com/v.mp4"),
    })
  })

  test("keys enclosures by media id", () => {
    const data = {
      content: '<img src="https://e.com/p.jpg">',
      enclosure: {
        photo: {"https://e.com/p.jpg": "photo", "ftp://e.com/q.jpg": ""},
        audio: {"https://e.com/a.mp3": true},
        video: {"https://e.com/v.mp4": true},
      },
    }
    const sources = rewriteMedia(data)

    const p = mediaId("https://e.com/p.jpg")
    const a = mediaId("https://e.com/a.mp3")
    const v = mediaId("https://e.com/v.mp4")
    assert.deepEqual(data.enclosure, {
      photo: {[p]: "photo"},
      audio: {[a]: true},
      video: {[v]: true},
    })
    // The same image in the content and an enclosure is fetched once.
    assert.deepEqual(Object.fromEntries(sources), {
      [p]: image("https://e.com/p.jpg"),
      [a]: audioVideo("https://e.com/a.mp3"),
      [v]: audioVideo("https://e.com/v.mp4"),
    })
  })
})

describe("media queue", async () => {
  const {user, dir} = await startHolster("host")
  const hits = {}
  const order = []
  let failures = 1
  // Enough for three chunks.
  const mp3 = crypto.randomBytes(400 * 1024)
  const base = await startServer((req, res) => {
    hits[req.url] = (hits[req.url] ?? 0) + 1
    order.push(req.url)
    if (req.url.startsWith("/ok")) return res.end(png)
    if (req.url.startsWith("/audio")) {
      res.writeHead(200, {"Content-Type": "audio/mpeg; charset=binary"})
      return res.end(mp3)
    }
    if (req.url === "/huge.mp4") {
      res.writeHead(200, {"Content-Length": 400 * 1024 * 1024})
      return res.end()
    }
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
      return data.stored[id] && !data.queue[id] && !data.audioVideo[id]
    })
  // Queues the images an item uses, and returns their ids.
  const queue = async (item, ...srcs) => {
    const sources = new Map(srcs.map(s => [mediaId(s), image(s)]))
    await queueMedia(user, item, sources)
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
    assert.equal(stored.width, 800)
    assert.equal(stored.height, 600)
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

  test("stores audio as it was downloaded, one chunk at a time", async () => {
    const src = `${base}/audio.mp3`
    const id = mediaId(src)
    await queueMedia(user, "item-audio", new Map([[id, audioVideo(src)]]))

    const stored = await waitFor(() => meta(id))
    assert.equal(stored.mimeType, "audio/mpeg")
    assert.equal(stored.size, mp3.length)
    assert.equal(stored.chunkCount, 3)
    const chunks = await user.get("media").next(id).next("chunks")
    const data = Buffer.concat(
      Object.keys(chunks)
        .sort((a, b) => a - b)
        .map(idx => Buffer.from(chunks[idx].data, "base64")),
    )
    assert.ok(data.equals(mp3))
    await savedAsStored(id)
    // The download isn't kept once it's stored.
    assert.deepEqual(await fs.readdir(path.join(dir, ".media-downloads")), [])
  })

  test("fails media over the size limit without downloading it", async () => {
    const src = `${base}/huge.mp4`
    const id = mediaId(src)
    await queueMedia(user, "item-huge", new Map([[id, audioVideo(src)]]))

    assert.deepEqual(await waitFor(() => meta(id)), {failed: true})
    assert.equal(hits["/huge.mp4"], 1)
  })

  test("stores images before audio and video", async () => {
    const audio = `${base}/audio-later.mp3`
    const photo = `${base}/ok-first.png`
    order.length = 0
    const sources = new Map([
      [mediaId(audio), audioVideo(audio)],
      [mediaId(photo), image(photo)],
    ])
    await queueMedia(user, "item-order", sources)

    await savedAsStored(mediaId(audio))
    assert.deepEqual(order, ["/ok-first.png", "/audio-later.mp3"])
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
