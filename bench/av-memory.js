// Stores one large audio or video file through server/media.js and reports
// peak memory, to check it fits in the production heap. Usage:
// taskset -c 0 node --max-old-space-size=600 av-memory.js [MB]
import crypto from "node:crypto"
import fs from "node:fs/promises"
import http from "node:http"
import path from "node:path"
import {fileURLToPath} from "node:url"
import Holster from "@mblaney/holster/src/holster.js"
import {mediaId, queueMedia, startMedia} from "../server/media.js"

const mb = Number(process.argv[2] ?? 300)
const dirname = path.dirname(fileURLToPath(import.meta.url))
const dir = path.join(dirname, "data", "av-memory")
await fs.rm(dir, {recursive: true, force: true})
await fs.mkdir(dir, {recursive: true})

// Serves random bytes in 1MB writes, like a slow podcast host would.
const block = crypto.randomBytes(1024 * 1024)
const server = http
  .createServer(async (req, res) => {
    res.writeHead(200, {"Content-Type": "audio/mpeg"})
    for (let i = 0; i < mb; i++) {
      if (!res.write(block)) await new Promise(r => res.once("drain", r))
    }
    res.end()
  })
  .listen(9471)

const holster = Holster({file: path.join(dir, "radata"), secure: true})
const user = holster.user()
await new Promise(r => user.create("host", "password", () => r()))
await new Promise(r => user.auth("host", "password", () => r()))
await startMedia(user, path.join(dir, ".media.json"))

let peakRss = 0
let peakHeap = 0
const sample = setInterval(() => {
  const m = process.memoryUsage()
  peakRss = Math.max(peakRss, m.rss)
  peakHeap = Math.max(peakHeap, m.heapUsed)
}, 100)

const src = "http://localhost:9471/episode.mp3"
const id = mediaId(src)
const start = Date.now()
await queueMedia(user, "item", new Map([[id, {src, type: "audioVideo"}]]))
let meta = null
while (!meta?.mimeType && !meta?.failed) {
  await new Promise(r => setTimeout(r, 1000))
  meta = await user.get("media").next(id).next("meta")
}
clearInterval(sample)
const toMb = bytes => Math.round(bytes / 1048576)
console.log(
  `${mb}MB stored in ${Math.round((Date.now() - start) / 1000)}s,`,
  `${meta.chunkCount} chunks, peak RSS ${toMb(peakRss)}MB,`,
  `peak heap ${toMb(peakHeap)}MB`,
  meta.failed ? "(failed)" : "",
)
server.close()
process.exit(0)
