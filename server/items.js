import crypto from "crypto"
import {jsonFile, readJsonFile} from "./jsonFile.js"
import {releaseMedia} from "./media.js"

// Content hashes are kept for this long.
export const TWO_WEEKS = 1209600000
// Each feed keeps at least this many items, removing whole days, oldest first.
export const ITEM_LIMIT = 100

// Maps each feed to how many items it has on each day. They're published as
// feedDays/<url> so the browser knows which days have items, and saved to
// file, set in startItems.
const counts = new Map()
let save = () => Promise.resolve()
// A promise for the work being done on each feed, so it's done in order.
const working = new Map()

export function mapEnclosure(e) {
  if (!e) return null

  let found = false
  let enclosure = {}

  // Optimize by checking existence first before allocation
  if (e.photo?.length > 0) {
    enclosure.photo = {}
    for (const p of e.photo) {
      if (p?.link) {
        found = true
        enclosure.photo[p.link] = p.alt || ""
      }
    }
  }
  if (e.audio?.length > 0) {
    enclosure.audio = {}
    for (const a of e.audio) {
      if (a) {
        found = true
        enclosure.audio[a] = true
      }
    }
  }
  if (e.video?.length > 0) {
    enclosure.video = {}
    for (const v of e.video) {
      if (v) {
        found = true
        enclosure.video[v] = true
      }
    }
  }
  return found ? enclosure : null
}

export function mapCategory(c) {
  if (!c?.length) return null

  let found = false
  let category = {}
  for (const value of c) {
    if (value) {
      found = true
      category[value] = true
    }
  }
  return found ? category : null
}

export function createContentHash(data) {
  const hashInput = `${data.title}|${data.content}|${data.author}|${data.permalink}`
  return crypto.createHash("md5").update(hashInput).digest("hex")
}

// day is a helper function that returns the zero timestamp on the day of the
// given timestamp. This is used because items are grouped by day to make it
// easier for the browser to find recent items.
export function day(key) {
  const t = new Date(+key)
  return Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate())
}

// Identifies a stored item by its path in feedItems. An item that's sent
// again with a different day is stored again, so the day is part of it.
export function itemPath(url, dayKey, guid) {
  return `${url} ${dayKey} ${guid}`
}

// Loads how many items each feed has on each day.
export async function startItems(file) {
  save = jsonFile(file, saved)
  const data = await readJsonFile(file)
  for (const [url, days] of Object.entries(data ?? {})) {
    counts.set(
      url,
      new Map(Object.entries(days).map(([d, count]) => [Number(d), count])),
    )
  }
  console.log(`[ITEMS] ${counts.size} feeds`)
}

function saved() {
  const data = {}
  for (const [url, days] of counts) data[url] = Object.fromEntries(days)
  return data
}

export function feedCount() {
  return counts.size
}

// Runs task after any work already being done on url.
function inOrder(url, task) {
  const next = (working.get(url) ?? Promise.resolve())
    .catch(() => {})
    .then(task)
  const done = () => {
    if (working.get(url) === next) working.delete(url)
  }
  next.then(done, done)
  working.set(url, next)
  return next
}

// Returns the item guids stored on a feed's day.
async function dayGuids(user, url, dayKey) {
  const items = await user.get("feedItems").next(url).next(dayKey)
  return Object.entries(items ?? {})
    .filter(([guid, value]) => value && guid !== "_empty")
    .map(([guid]) => guid)
}

// Removes a feed's items on a day, releasing their media.
async function removeDay(user, url, dayKey) {
  for (const guid of await dayGuids(user, url, dayKey)) {
    await releaseMedia(user, itemPath(url, dayKey, guid))
  }
  await user.get("feedItems").next(url).next(dayKey).put(null)
  await user
    .get("feedDays")
    .next(url)
    .put({[dayKey]: null})
  counts.get(url)?.delete(dayKey)
}

// Records how many items a feed has on a day, and publishes it in feedDays.
// Call saveItems once the counts have been updated.
export async function countDay(user, url, dayKey) {
  const count = (await dayGuids(user, url, dayKey)).length
  if (!counts.has(url)) counts.set(url, new Map())
  if (count > 0) counts.get(url).set(dayKey, count)
  else counts.get(url).delete(dayKey)
  await user
    .get("feedDays")
    .next(url)
    .put({[dayKey]: count || null})
}

export function saveItems() {
  return save()
}

// Records an item that's been stored for a feed, and removes the feed's
// oldest days when it's over the limit. The newest days are kept until they
// have at least ITEM_LIMIT items between them.
export function itemStored(user, url, dayKey) {
  return inOrder(url, async () => {
    await countDay(user, url, dayKey)

    const newest = [...counts.get(url)].sort(([a], [b]) => b - a)
    let kept = 0
    for (const [oldDay, oldCount] of newest) {
      if (kept < ITEM_LIMIT) kept += oldCount
      else await removeDay(user, url, oldDay)
    }
    await save()
  })
}

// Removes all of a feed's items, for a feed that's been removed.
export function removeFeedItems(user, url) {
  return inOrder(url, async () => {
    for (const dayKey of [...(counts.get(url)?.keys() ?? [])]) {
      await removeDay(user, url, dayKey)
    }
    counts.delete(url)
    await save()
  })
}
