// Moves stored media from chunks to blobs: each media's meta gets a blob rel
// in place of its size and chunkCount, and its chunks are removed. Run it
// once, with the server stopped, from the server directory:
// node scripts/media-blobs.js
//
// Chunks are written to a file and stored from there, so large audio and
// video isn't held in memory.
import fs from "fs/promises"
import {openAsBlob} from "fs"
import http from "http"
import path from "path"
import Holster from "@mblaney/holster/src/holster.js"
import {readJsonFile} from "../jsonFile.js"

const username = process.env.HOLSTER_USER_NAME ?? "host"
const password = process.env.HOLSTER_USER_PASSWORD ?? "password"

// A server that isn't listening, so holster doesn't connect to any peers.
const holster = Holster({secure: true, server: http.createServer()})
const user = holster.user()
await new Promise((resolve, reject) => {
  user.auth(username, password, err =>
    err ? reject(new Error(err)) : resolve(),
  )
})

const data = await readJsonFile(path.join(process.cwd(), ".media.json"))
const ids = Object.keys(data?.stored ?? {})
const file = path.join(process.cwd(), ".media-blobs.tmp")

let moved = 0
let skipped = 0
let failed = 0
for (const id of ids) {
  const meta = await user.get("media").next(id).next("meta")
  if (!meta?.mimeType || !meta.chunkCount) {
    skipped++
    continue
  }

  try {
    const out = await fs.open(file, "w")
    try {
      for (let idx = 0; idx < meta.chunkCount; idx++) {
        const chunk = await user.get("media").next(id).next("chunks").next(idx)
        if (typeof chunk?.data !== "string") throw new Error(`no chunk ${idx}`)

        await out.write(Buffer.from(chunk.data, "base64"))
      }
    } finally {
      await out.close()
    }

    const blob = await openAsBlob(file)
    if (blob.size !== meta.size) {
      throw new Error(`size ${blob.size} isn't ${meta.size}`)
    }

    await user
      .get("media")
      .next(id)
      .next("meta")
      .put({blob, size: null, chunkCount: null})
    // Each chunk's data is removed itself, since removing the nodes above it
    // would leave it stored.
    for (let idx = 0; idx < meta.chunkCount; idx++) {
      await user
        .get("media")
        .next(id)
        .next("chunks")
        .next(idx)
        .put({data: null})
    }
    await user.get("media").next(id).next("chunks").put(null)
    moved++
  } catch (err) {
    failed++
    console.log(`Couldn't move ${id}:`, err.message)
  }
}
await fs.rm(file, {force: true})
console.log(
  `Moved ${moved} of ${ids.length}, skipped ${skipped}, failed ${failed}`,
)
process.exit(0)
