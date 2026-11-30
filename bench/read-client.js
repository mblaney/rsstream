// Reads images from the host's media the way a browser would show an item
// list, for run.js's read scenario. Prints its timings as JSON.
// Usage: node read-client.js <port> <host pub> <ids file> <store dir> <page>
import fs from "node:fs/promises"
import Holster from "@mblaney/holster/src/holster.js"

const [port, host, idsFile, file, page] = process.argv.slice(2)
const ids = JSON.parse(await fs.readFile(idsFile, "utf8"))
const pageSize = Number(page)

const holster = Holster({peers: [`ws://localhost:${port}`], file})
const user = holster.user()

async function readImage(id) {
  const meta = await user.get([host, "media"]).next(id).next("meta")
  const chunks = await user.get([host, "media"]).next(id).next("chunks")
  const parts = []
  for (let idx = 0; idx < (meta?.chunkCount ?? 0); idx++) {
    const chunk = chunks?.[idx]?.data
    if (!chunk) return false
    parts.push(Buffer.from(chunk, "base64"))
  }
  return Buffer.concat(parts).length === meta.size
}

// Reads the images a page at a time, all of a page at once, and times each
// page until all of its images are complete.
async function pass() {
  const pages = []
  let missing = 0
  for (let i = 0; i < ids.length; i += pageSize) {
    const start = performance.now()
    const results = await Promise.all(ids.slice(i, i + pageSize).map(readImage))
    pages.push(performance.now() - start)
    missing += results.filter(ok => !ok).length
  }
  pages.sort((a, b) => a - b)
  const at = p => Math.round(pages[Math.floor(pages.length * p)])
  return {pages: pages.length, p50Ms: at(0.5), p95Ms: at(0.95), missing}
}

// Lets the websocket connect before timing anything.
await new Promise(r => setTimeout(r, 1000))
const first = await pass()
const second = await pass()
console.log(JSON.stringify({first, second}))
// Give the client's store time to finish writing.
await new Promise(r => setTimeout(r, 3000))
process.exit(0)
