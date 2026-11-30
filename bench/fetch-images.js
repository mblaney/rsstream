// Downloads a sample of real feed images into data/images, for run.js to
// resize and store. Usage: node fetch-images.js [count]
import fs from "node:fs/promises"
import path from "node:path"
import crypto from "node:crypto"

const feeds = [
  "https://rss.nytimes.com/services/xml/rss/nyt/HomePage.xml",
  "https://feeds.bbci.co.uk/news/world/rss.xml",
  "https://techcrunch.com/feed",
  "https://www.wired.com/feed",
  "https://www.cbssports.com/rss/headlines",
]
const count = Number(process.argv[2] ?? 200)
const dir = path.join(import.meta.dirname, "data", "images")

// Image addresses from <img src>, media:content, media:thumbnail and
// enclosure url attributes.
const pattern =
  /(?:<img[^>]+src=["']|&lt;img[^&]+src=&quot;|url=["'])(https?:\/\/[^"'&]+?\.(?:jpe?g|png|gif|webp)[^"'&]*|https?:\/\/[^"'&]*images?[^"'&]*)["'&]/gi

async function fetchWithTimeout(url) {
  return fetch(url, {
    signal: AbortSignal.timeout(15000),
    headers: {"User-Agent": "rsstream-bench"},
  })
}

await fs.mkdir(dir, {recursive: true})
const urls = new Set()
for (const feed of feeds) {
  try {
    const xml = await (await fetchWithTimeout(feed)).text()
    for (const match of xml.matchAll(pattern)) urls.add(match[1])
  } catch (err) {
    console.log(`Could not fetch ${feed}: ${err.message}`)
  }
}
console.log(`Found ${urls.size} image addresses`)

let saved = 0
for (const url of urls) {
  if (saved >= count) break
  try {
    const res = await fetchWithTimeout(url)
    const type = res.headers.get("content-type") ?? ""
    if (!res.ok || !type.startsWith("image/")) continue

    const body = Buffer.from(await res.arrayBuffer())
    const id = crypto.createHash("sha256").update(url).digest("hex")
    await fs.writeFile(path.join(dir, id), body)
    saved++
  } catch (err) {
    console.log(`Could not fetch ${url}: ${err.message}`)
  }
}
console.log(`Saved ${saved} images to ${dir}`)
