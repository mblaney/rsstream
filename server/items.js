import crypto from "crypto"
import {releaseMedia} from "./media.js"

// Items older than this are ignored and removed, and their content hashes
// are kept for the same time.
export const TWO_WEEKS = 1209600000

// removeDays is a set of days where old data has already been removed so that
// holster doesn't need to be checked every time an item is added.
export const removeDays = new Set()

// Cleanup queue to batch cleanup operations
export const cleanupQueue = new Set()
export const processingCleanup = new Set() // Track days currently being processed
let cleanupTimer = null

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

// Optimized cleanup scheduler to batch operations and limit memory growth
export function scheduleCleanup(user, twoWeeksAgo) {
  const removeKey = day(twoWeeksAgo)

  // Skip if already processed or queued
  if (removeDays.has(removeKey) || cleanupQueue.has(removeKey)) {
    return
  }

  cleanupQueue.add(removeKey)

  // Debounce cleanup operations to batch them
  if (cleanupTimer) {
    clearTimeout(cleanupTimer)
  }

  cleanupTimer = setTimeout(async () => {
    const keysToProcess = Array.from(cleanupQueue)
    cleanupQueue.clear()

    console.log(`Processing cleanup for ${keysToProcess.length} day(s)`)

    for (const key of keysToProcess) {
      if (removeDays.has(key) || processingCleanup.has(key)) continue

      processingCleanup.add(key) // Mark as currently processing
      try {
        await processCleanupForDay(user, key)
        removeDays.add(key)
      } catch (error) {
        console.error(`Cleanup failed for day ${key}:`, error)
        // Try the same day again shortly.
        setTimeout(() => scheduleCleanup(user, key), 5000)
      } finally {
        processingCleanup.delete(key) // Remove from processing set
      }
    }

    // Limit removeDays memory growth - keep only last 30 days of tracking
    if (removeDays.size > 30) {
      const sortedDays = Array.from(removeDays).sort()
      const oldestDays = sortedDays.slice(0, sortedDays.length - 30)
      oldestDays.forEach(d => removeDays.delete(d))
    }
  }, 1000) // 1 second debounce
}

export async function processCleanupForDay(user, removeKey) {
  const remove = await user.get("remove").next(removeKey)
  if (!remove) return

  const items = Object.values(remove).filter(item => item)
  console.log(`Cleaning up ${items.length} items for day ${removeKey}`)

  // Process cleanup in batches to avoid overwhelming the system
  const BATCH_SIZE = 50
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    const batch = items.slice(i, i + BATCH_SIZE)

    await Promise.allSettled(
      batch.map(item =>
        user
          .get("feedItems")
          .next(item.url)
          .next(removeKey)
          .next(item.guid)
          .put(null),
      ),
    )

    for (const item of batch) {
      await releaseMedia(user, itemPath(item.url, removeKey, item.guid))
    }

    // Small delay between batches to prevent overwhelming the system
    if (i + BATCH_SIZE < items.length) {
      await new Promise(r => setTimeout(r, 10))
    }
  }

  // Remove the cleanup tracking data (only if it existed)
  try {
    await user.get("remove").next(removeKey).put(null)
  } catch (err) {
    if (err.message !== `error ${removeKey} not found`) {
      console.log(`Error removing cleanup key ${removeKey}:`, err)
    }
  }
}

// Write a sentinel value for each feed that has no items on a given day.
// Clients receiving the sentinel can return immediately from local store on
// future requests for that day, avoiding a network round-trip for empty days.
// If real items later arrive for the day, they are stored alongside the
// sentinel via HAM and clients will see them on their next session.
export async function writeSentinelsForDay(user, dayKey) {
  const feedsNode = await user.get("feeds")
  if (!feedsNode) return
  const feedUrls = Object.keys(feedsNode).filter(k => k !== "_")
  for (const url of feedUrls) {
    const existing = await user.get("feedItems").next(url).next(dayKey)
    if (!existing) {
      await user.get("feedItems").next(url).next(dayKey).put({_empty: true})
    }
  }
}

// Runs at midnight UTC each day for the day that just completed, naturally
// covering the 14-day history window over time. The next run is scheduled
// first so an error doesn't stop the job.
export function scheduleDailySentinelJob(user) {
  const now = Date.now()
  const nextMidnight = day(now) + 86400000
  setTimeout(() => {
    scheduleDailySentinelJob(user)
    writeSentinelsForDay(user, day(Date.now()) - 86400000).catch(err =>
      console.log("Error writing sentinels:", err),
    )
  }, nextMidnight - now)
}
