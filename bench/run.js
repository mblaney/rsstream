// Benchmarks storing feed images in holster the way the planned media queue
// would. See README.md for how to run it.
import fs from "node:fs/promises"
import path from "node:path"
import crypto from "node:crypto"
import v8 from "node:v8"
import {execFile} from "node:child_process"
import {promisify} from "node:util"
import sharp from "sharp"
import Holster from "@mblaney/holster/src/holster.js"

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .map(arg => arg.replace(/^--/, "").split("="))
    .map(([key, value]) => [key, value ?? "true"]),
)
const scenario = args.scenario ?? "resize"
const count = Number(args.images ?? 500)
const chunkSize = Number(args["chunk-kb"] ?? 200) * 1024
const port = Number(args.port ?? 9600)

const benchDir = import.meta.dirname
const imagesDir = path.join(benchDir, "data", "images")
const storeDir = path.join(benchDir, "data", `store-${scenario}`)

// The server has one core.
sharp.concurrency(1)

const mb = bytes => Math.round(bytes / 1048576)

async function loadSamples() {
  const names = await fs.readdir(imagesDir)
  if (names.length === 0) throw new Error("Run fetch-images.js first")
  return Promise.all(names.map(name => fs.readFile(path.join(imagesDir, name))))
}

function resize(buffer) {
  return sharp(buffer, {animated: false})
    .rotate()
    .resize({width: 800, height: 800, fit: "inside", withoutEnlargement: true})
    .webp({quality: 75})
    .toBuffer()
}

async function startHost() {
  await fs.rm(storeDir, {recursive: true, force: true})
  await fs.mkdir(storeDir, {recursive: true})
  const file = path.join(storeDir, "radata")
  const holster = Holster({
    secure: true,
    userLimit: true,
    port,
    file,
  })
  const user = holster.user()
  await new Promise(r => user.create("host", "password", () => r()))
  await new Promise((r, j) =>
    user.auth("host", "password", e => (e ? j(e) : r())),
  )
  // userLimit reads this from the store's parent directory.
  await fs.writeFile(
    path.join(storeDir, ".user_limit.json"),
    JSON.stringify({[user.is.pub]: 100000}),
  )
  // Give holster a moment to load the new limit.
  await new Promise(r => setTimeout(r, 61000))
  return {holster, user}
}

// Stores one image as media/<id>/chunks/<idx> and media/<id>/meta, the
// layout haza uses.
async function storeImage(user, id, data) {
  const base64 = data.toString("base64")
  const chunks = Math.max(1, Math.ceil(base64.length / chunkSize))
  for (let idx = 0; idx < chunks; idx++) {
    const chunk = base64.slice(idx * chunkSize, (idx + 1) * chunkSize)
    await user.get("media").next(id).next("chunks").next(idx).put({data: chunk})
  }
  const meta = {mimeType: "image/webp", size: data.length, chunkCount: chunks}
  await user.get("media").next(id).next("meta").put(meta)
}

async function dirSize(dir) {
  let total = 0
  let files = 0
  for (const name of await fs.readdir(dir)) {
    const stat = await fs.stat(path.join(dir, name))
    total += stat.size
    files++
  }
  return {total, files}
}

async function runResize(samples) {
  const times = []
  let inBytes = 0
  let outBytes = 0
  for (let i = 0; i < count; i++) {
    const input = samples[i % samples.length]
    const start = performance.now()
    const output = await resize(input)
    times.push(performance.now() - start)
    inBytes += input.length
    outBytes += output.length
  }
  times.sort((a, b) => a - b)
  return {
    images: count,
    avgMs: Math.round(times.reduce((a, b) => a + b, 0) / times.length),
    p95Ms: Math.round(times[Math.floor(times.length * 0.95)]),
    avgInKB: Math.round(inBytes / count / 1024),
    avgOutKB: Math.round(outBytes / count / 1024),
  }
}

async function runWrite(samples) {
  const resized = []
  for (const sample of samples) resized.push(await resize(sample))
  const {user} = await startHost()

  const memory = []
  const start = performance.now()
  for (let i = 0; i < count; i++) {
    const id = crypto.randomBytes(16).toString("hex")
    await storeImage(user, id, resized[i % resized.length])
    if ((i + 1) % 50 === 0) {
      const {heapUsed, rss} = process.memoryUsage()
      memory.push({images: i + 1, heapMB: mb(heapUsed), rssMB: mb(rss)})
      console.log(`${i + 1} images, heap ${mb(heapUsed)}MB, rss ${mb(rss)}MB`)
    }
  }
  const seconds = (performance.now() - start) / 1000
  // Let radisk finish writing before measuring the store.
  await new Promise(r => setTimeout(r, 5000))
  const store = await dirSize(path.join(storeDir, "radata"))
  return {
    images: count,
    seconds: Math.round(seconds),
    msPerImage: Math.round((seconds * 1000) / count),
    peakHeapMB: Math.max(...memory.map(m => m.heapMB)),
    peakRssMB: Math.max(...memory.map(m => m.rssMB)),
    storeMB: mb(store.total),
    storeFiles: store.files,
    memory,
  }
}

function latency(reads) {
  const ms = reads.map(r => r.ms).sort((a, b) => a - b)
  if (ms.length === 0) return {reads: 0}

  const at = p => Math.round(ms[Math.floor(ms.length * p)] * 10) / 10
  return {reads: ms.length, p50Ms: at(0.5), p95Ms: at(0.95), maxMs: at(0.999)}
}

// Writes images while reading a set of small nodes written at the start, like
// accounts and feeds, to see how reads behave when holster frees memory. The
// small nodes are the oldest by write time, so they're trimmed first.
async function runRebound(samples) {
  const resized = []
  for (const sample of samples) resized.push(await resize(sample))
  const {user} = await startHost()

  const hot = Number(args.hot ?? 500)
  for (let i = 0; i < hot; i++) {
    await user
      .get("hot")
      .next(`node${i}`)
      .put({title: `Node ${i}`, count: i})
  }

  // Holster logs a line each time it frees memory.
  const trims = []
  const log = console.log
  console.log = (...line) => {
    if (String(line[0]).startsWith("[HOLSTER-MEMORY]")) {
      trims.push(performance.now())
    }
    log(...line)
  }

  const reads = []
  let writing = true
  const reader = (async () => {
    while (writing) {
      const key = `node${Math.floor(Math.random() * hot)}`
      const start = performance.now()
      await user.get("hot").next(key)
      reads.push({at: start, ms: performance.now() - start})
      await new Promise(r => setTimeout(r, 20))
    }
  })()

  const memory = []
  const start = performance.now()
  for (let i = 0; i < count; i++) {
    const id = crypto.randomBytes(16).toString("hex")
    await storeImage(user, id, resized[i % resized.length])
    if ((i + 1) % 250 === 0) {
      const {heapUsed, rss} = process.memoryUsage()
      memory.push({images: i + 1, heapMB: mb(heapUsed), rssMB: mb(rss)})
      log(`${i + 1} images, heap ${mb(heapUsed)}MB, rss ${mb(rss)}MB`)
    }
  }
  const seconds = (performance.now() - start) / 1000
  writing = false
  await reader
  console.log = log

  // Reads in the 10 seconds after each trim, against all the others.
  const afterTrim = r => trims.some(t => r.at >= t && r.at < t + 10000)
  return {
    images: count,
    hotNodes: hot,
    seconds: Math.round(seconds),
    trims: trims.length,
    readsOtherwise: latency(reads.filter(r => !afterTrim(r))),
    readsAfterTrim: latency(reads.filter(afterTrim)),
    peakHeapMB: Math.max(...memory.map(m => m.heapMB)),
    peakRssMB: Math.max(...memory.map(m => m.rssMB)),
    memory,
  }
}

// Stores the images, then reads them from a separate client process on
// another core, the way a browser would show them. The second client starts
// with the first one's store, like reopening the app.
async function runRead(samples) {
  const resized = []
  for (const sample of samples) resized.push(await resize(sample))
  const {user} = await startHost()

  const ids = []
  for (let i = 0; i < count; i++) {
    const id = crypto.randomBytes(16).toString("hex")
    await storeImage(user, id, resized[i % resized.length])
    ids.push(id)
  }
  const idsFile = path.join(storeDir, "ids.json")
  await fs.writeFile(idsFile, JSON.stringify(ids))

  const page = Number(args.page ?? 20)
  const client = path.join(storeDir, "client")
  const read = async () => {
    const {stdout} = await promisify(execFile)(
      "taskset",
      [
        "-c",
        args["client-cpu"] ?? "1",
        "node",
        path.join(benchDir, "read-client.js"),
        port,
        user.is.pub,
        idsFile,
        client,
        page,
      ],
      {maxBuffer: 10 * 1048576},
    )
    return JSON.parse(stdout.trim().split("\n").pop())
  }
  const opened = await read()
  const reopened = await read()
  return {
    images: count,
    imagesPerPage: page,
    cold: opened.first,
    warm: opened.second,
    reopened: reopened.first,
  }
}

const samples = await loadSamples()
const runners = {
  resize: runResize,
  write: runWrite,
  rebound: runRebound,
  read: runRead,
}
if (!runners[scenario]) throw new Error(`Unknown scenario ${scenario}`)

console.log(`Running ${scenario} with ${count} images`)
const result = {
  scenario,
  chunkKB: chunkSize / 1024,
  // Holster trims its memory against Node's heap limit, set with
  // --max-old-space-size.
  heapLimitMB: mb(v8.getHeapStatistics().heap_size_limit),
  ...(await runners[scenario](samples)),
}
const resultsDir = path.join(benchDir, "results")
await fs.mkdir(resultsDir, {recursive: true})
const name = `${scenario}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`
await fs.writeFile(path.join(resultsDir, name), JSON.stringify(result, null, 2))
const {memory, ...summary} = result
console.log(summary)
process.exit(0)
