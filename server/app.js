import express from "express"
import fetch from "node-fetch"
import path from "path"
import {fileURLToPath} from "url"
import fs from "fs/promises"
import Holster from "@mblaney/holster/src/holster.js"
import routerAdmin from "@mblaney/holster-router"
import {groupsUpdated, setPaused, updatePausedFeeds} from "./feeds.js"
import {
  TWO_WEEKS,
  cleanupQueue,
  createContentHash,
  day,
  itemPath,
  mapCategory,
  mapEnclosure,
  processingCleanup,
  removeDays,
  scheduleCleanup,
  scheduleDailySentinelJob,
} from "./items.js"
import {queueMedia, rewriteImages, startMedia} from "./media.js"

const holster = Holster({
  secure: true,
  port: 8765,
  userLimit: true,
  // In MB for each account, which includes copies of bookmarked images.
  defaultLimit: 10,
})
const user = holster.user()
const dirname = path.dirname(fileURLToPath(import.meta.url))
const HASH_CACHE_FILE = path.join(dirname, ".hash_cache.json")
const MEDIA_FILE = path.join(dirname, ".media.json")
const USER_STORAGE_FILE = ".user_storage.json"
const HOST_STORAGE_LIMIT = parseInt(process.env.HOST_STORAGE_LIMIT, 10) || 1024
const addFeedUrl = process.env.ADD_FEED_URL
const addFeedID = process.env.ADD_FEED_ID
const addFeedApiKey = process.env.ADD_FEED_API_KEY

const username = process.env.HOLSTER_USER_NAME ?? "host"
const password = process.env.HOLSTER_USER_PASSWORD ?? "password"

const {router, admin} = routerAdmin(holster, {
  username,
  password,
  hostStorageLimit: HOST_STORAGE_LIMIT,
  appHost: process.env.APP_HOST,
  mailFrom: process.env.MAIL_FROM,
  mailBcc: process.env.MAIL_BCC,
  federatedHosts: process.env.FEDERATED_HOSTS,
  accountDefaults: {feeds: 10, subscribed: 0},
  signup: process.env.SIGNUP === "true",
  // Subscriptions are encrypted with each account's data key.
  dataKeys: true,
  authenticated,
})

function basicAuth(req, res, next) {
  const auth = (req.headers.authorization || "").split(" ")[1] || ""
  const [u, p] = Buffer.from(auth, "base64").toString().split(":")
  if (u === username && p === password) {
    next()
  } else {
    res.status(401).end()
  }
}

// Application-level caching and deduplication

// Request deduplication - maps each item being processed to its start time
const pendingRequests = new Map()

// Content hash cache to avoid processing unchanged data
const contentHashCache = new Map()

// When activity tracking started, used for accounts that haven't read a
// group since then. Set in authenticated.
let activitySince = 0

// Load hash cache from disk on startup
async function loadHashCache() {
  try {
    const data = await fs.readFile(HASH_CACHE_FILE, "utf8")
    const cached = JSON.parse(data)
    const now = Date.now()

    for (const [key, value] of Object.entries(cached)) {
      // Only restore entries that haven't expired
      if (now - value.timestamp <= TWO_WEEKS) {
        contentHashCache.set(key, value)
      }
    }

    console.log(`Loaded ${contentHashCache.size} entries from hash cache`)
  } catch (err) {
    // File doesn't exist on first run or is corrupted - that's fine
    if (err.code !== "ENOENT") {
      console.log("Error loading hash cache:", err.message)
    }
  }
}

// Save hash cache to disk periodically
async function saveHashCache() {
  try {
    const cached = {}
    for (const [key, value] of contentHashCache.entries()) {
      cached[key] = value
    }
    await fs.writeFile(HASH_CACHE_FILE, JSON.stringify(cached), "utf8")
  } catch (err) {
    console.log("Error saving hash cache:", err.message)
  }
}

// Processing statistics (queue removed - now processing directly)
let processingStats = {
  averageProcessingTime: 0,
  totalProcessed: 0,
  lastProcessedTime: 0,
  delayThreshold: 2000,
  currentDelay: 0,
  lastReset: Date.now(),
}

// Performance monitoring
let requestStats = {
  totalRequests: 0,
  averageTime: 0,
  lastReset: Date.now(),
}

// Database operation monitoring
let dbStats = {
  totalOps: 0,
  slowOps: 0,
  averageDbTime: 0,
  errorCount: 0,
  lastReset: Date.now(),
}

// Periodic cache cleanup and persistence
setInterval(async () => {
  const now = Date.now()
  // Clean up expired content hash cache entries
  const hashExpiredKeys = []
  for (const [key, value] of contentHashCache.entries()) {
    if (now - value.timestamp > TWO_WEEKS) {
      hashExpiredKeys.push(key)
    }
  }
  hashExpiredKeys.forEach(key => contentHashCache.delete(key))

  // Clean up stale pending requests (over 10 minutes old)
  const staleKeys = []
  for (const [key, startTime] of pendingRequests.entries()) {
    if (now - startTime > 600000) {
      staleKeys.push(key)
    }
  }
  staleKeys.forEach(key => pendingRequests.delete(key))

  if (hashExpiredKeys.length + staleKeys.length > 0) {
    console.log(
      `Cleaned up ${hashExpiredKeys.length} content hash entries, ${staleKeys.length} stale requests`,
    )
  }

  // Save hash cache to disk
  await saveHashCache()
}, 60000) // Every minute

// Memory and performance monitoring
setInterval(async () => {
  const used = process.memoryUsage()
  const uptime = process.uptime()

  if (user.is) {
    try {
      const storageData = JSON.parse(
        await fs.readFile(USER_STORAGE_FILE, "utf8"),
      )
      const hostBytes = storageData[user.is.pub] ?? 0
      const hostMB = Math.round(hostBytes / 1048576)
      const pct = Math.round((hostMB / HOST_STORAGE_LIMIT) * 100)
      const warning =
        hostMB >= HOST_STORAGE_LIMIT * 0.9 ? " WARNING: near limit" : ""
      console.log(
        `[MONITOR] Host storage: ${hostMB}MB / ${HOST_STORAGE_LIMIT}MB (${pct}%)${warning}`,
      )
    } catch (err) {
      if (err.code !== "ENOENT")
        console.log("[MONITOR] Error reading host storage:", err.message)
    }
  }

  console.log(
    `[MONITOR] Memory: ${Math.round(used.rss / 1024 / 1024)}MB RSS, ${Math.round(used.heapUsed / 1024 / 1024)}MB Heap`,
  )
  console.log(
    `[MONITOR] Requests: ${requestStats.totalRequests} total, avg: ${Math.round(requestStats.averageTime)}ms`,
  )
  console.log(
    `[MONITOR] Database: ${dbStats.totalOps} ops, ${dbStats.slowOps} slow (>2s), avg: ${Math.round(dbStats.averageDbTime)}ms, errors: ${dbStats.errorCount}`,
  )
  console.log(
    `[MONITOR] Processing: processed=${processingStats.totalProcessed}, avg=${Math.round(processingStats.averageProcessingTime)}ms, delay=${processingStats.currentDelay}ms, pending=${pendingRequests.size}`,
  )
  console.log(
    `[MONITOR] Caches: removeDays=${removeDays.size}, cleanup=${cleanupQueue.size}, processing=${processingCleanup.size}, contentHash=${contentHashCache.size}`,
  )
  console.log(`[MONITOR] Uptime: ${Math.round(uptime)}s`)

  // Reset stats once per day
  if (Date.now() - requestStats.lastReset > 86400000) {
    requestStats = {totalRequests: 0, averageTime: 0, lastReset: Date.now()}
    dbStats = {
      totalOps: 0,
      slowOps: 0,
      averageDbTime: 0,
      errorCount: 0,
      lastReset: Date.now(),
    }
    processingStats = {
      averageProcessingTime: 0,
      totalProcessed: 0,
      lastProcessedTime: 0,
      delayThreshold: 2000,
      currentDelay: 0,
      lastReset: Date.now(),
    }
  }
}, 60000) // Every minute

// Load hash cache from disk to avoid reprocessing items on restart
await loadHashCache()
scheduleDailySentinelJob(user)

const app = express()
// The app runs behind a reverse proxy, so this lets holster-router's signup
// rate limits see the caller's address rather than the proxy's.
app.set("trust proxy", 1)
app.use(express.json())
app.use(express.static(path.join(dirname, "../browser/build")))
app.use(router)
app.use("/private", basicAuth)
app.use("/private", admin)

app.post("/add-feed", async (req, res) => {
  const code = req.body.code
  if (!code) {
    res.status(400).send({error: "code required"})
    return
  }
  if (!req.body.url) {
    res.status(400).send({error: "url required"})
    return
  }
  if (!user.is) {
    res.status(500).send("Host error")
    return
  }

  const account = await user.get("accounts").next(code)
  if (!account) {
    res.status(404).send({error: "Account not found"})
    return
  }

  const url = await holster.SEA.verify(req.body.url, account)
  if (!url) {
    res.status(400).send({error: "Could not verify signed url"})
    return
  }

  if (account.subscribed >= account.feeds) {
    res
      .status(400)
      .send(`Account currently has a limit of ${account.feeds} feeds`)
    return
  }

  if (req.body.fake) {
    const data = {
      title: url,
      description: "",
      html_url: url,
      language: "",
      image: "",
      subscriber_count: 1,
    }
    await user.get("feeds").next(url).put(data)
    await user
      .get("accounts")
      .next(code)
      .put({subscribed: account.subscribed + 1})
    res.send({add: {url, title: url}})
    return
  }

  if (!addFeedUrl || !addFeedID || !addFeedApiKey) {
    res.status(500).send({error: "Could not add feed, env not set"})
    return
  }

  try {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 30000)
    let add
    try {
      add = await fetch(addFeedUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: `id=${addFeedID}&key=${addFeedApiKey}&action=add-feed&xmlUrl=${encodeURIComponent(url)}`,
        signal: controller.signal,
      })
    } catch (err) {
      clearTimeout(timeoutId)
      if (err.name === "AbortError") {
        console.log("Timeout adding feed", url)
        res
          .status(503)
          .send({error: "Feed request timed out, please try again"})
        return
      }
      throw err
    } finally {
      clearTimeout(timeoutId)
    }
    if (!add.ok) {
      console.log("Error from", addFeedUrl, url, add.statusText)
      res.status(500).send({error: "Error adding feed"})
      return
    }

    const feed = await add.json()
    if (feed.error) {
      console.log("Error from", addFeedUrl, url)
      console.log(feed.error)
      res.status(400).send({error: feed.error})
      return
    }

    if (!feed.add || !feed.add.url || !feed.add.title) {
      console.log("No feed data from", addFeedUrl, url)
      console.log(feed)
      res.status(400).send({error: "A feed wasn't found at this address"})
      return
    }

    const data = {
      title: feed.add.title,
      description: feed.add.description ?? "",
      html_url: feed.add.html_url ?? "",
      language: feed.add.language ?? "",
      image: feed.add.image ?? "",
      subscriber_count: 1,
      // Dobrado adds feeds unpaused, including one that was removed while
      // paused.
      paused: false,
    }
    await user.get("feeds").next(feed.add.url).put(data)
    await user
      .get("accounts")
      .next(code)
      .put({subscribed: account.subscribed + 1})
    res.send(feed)
  } catch (error) {
    console.log(error)
    res.status(500).send({error: "Error adding feed"})
  }
})

app.post("/add-subscriber", async (req, res) => {
  const code = req.body.code
  if (!code) {
    res.status(400).send({error: "code required"})
    return
  }
  if (!req.body.url) {
    res.status(400).send({error: "url required"})
    return
  }
  if (!user.is) {
    res.status(500).send("Host error")
    return
  }

  const account = await user.get("accounts").next(code)
  if (!account) {
    res.status(404).send({error: "Account not found"})
    return
  }

  const url = await holster.SEA.verify(req.body.url, account)
  if (!url) {
    res.status(400).send({error: "Could not verify signed url"})
    return
  }

  if (account.subscribed >= account.feeds) {
    res
      .status(400)
      .send(`Account currently has a limit of ${account.feeds} feeds`)
    return
  }

  const feed = await user.get("feeds").next(url)
  if (!feed) {
    console.log("Feed not found for add-subscriber", url)
    res.end()
    return
  }

  // The new subscriber is active, so the feed needs processing again.
  if (feed.paused) await setPaused(user, url, false)

  await user
    .get("feeds")
    .next(url)
    .put({subscriber_count: feed.subscriber_count + 1})
  await user
    .get("accounts")
    .next(code)
    .put({subscribed: account.subscribed + 1})
  res.end()
})

app.post("/remove-subscriber", async (req, res) => {
  const code = req.body.code
  if (!code) {
    res.status(400).send({error: "code required"})
    return
  }
  if (!req.body.url) {
    res.status(400).send({error: "url required"})
    return
  }
  if (!user.is) {
    res.status(500).send("Host error")
    return
  }

  const account = await user.get("accounts").next(code)
  if (!account) {
    res.status(404).send({error: "Account not found"})
    return
  }

  const url = await holster.SEA.verify(req.body.url, account)
  if (!url) {
    res.status(400).send({error: "Could not verify signed url"})
    return
  }

  const feed = await user.get("feeds").next(url, {".": "subscriber_count"})
  if (!feed) {
    console.log("Feed not found for remove-subscriber", url)
    res.end()
    return
  }

  if (feed.subscriber_count === 0) {
    console.log("remove-subscriber called but subscriber_count is 0", url)
    res.end()
    return
  }

  // The subscriber is still removed below when the feed can't be.
  if (feed.subscriber_count === 1) {
    if (!addFeedUrl || !addFeedID || !addFeedApiKey) {
      console.log("Could not remove feed, env not set")
    } else {
      try {
        const remove = await fetch(addFeedUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: `id=${addFeedID}&key=${addFeedApiKey}&action=remove-feed&xmlUrl=${encodeURIComponent(url)}`,
        })
        if (!remove.ok) {
          console.log("Error from", addFeedUrl, url, remove.statusText)
        }
      } catch (error) {
        console.log(error)
      }
    }
  }

  await user
    .get("feeds")
    .next(url)
    .put({subscriber_count: feed.subscriber_count - 1})
  await user
    .get("accounts")
    .next(code)
    .put({subscribed: account.subscribed - 1})
  res.end()
})

app.post("/private/remove-feed", async (req, res) => {
  if (!req.body.url) {
    res.status(400).send("url required")
    return
  }
  if (!user.is) {
    res.status(500).send("Host error")
    return
  }

  // Don't modify subscriber_count so users can still call remove-subscriber.
  const data = {
    title: "",
    description: "",
    html_url: "",
    language: "",
    image: "",
  }
  await user.get("feeds").next(req.body.url).put(data)
  res.end()
})

app.post("/private/add-item", async (req, res) => {
  const startTime = Date.now()

  if (!req.body.url) {
    res.status(400).send("url required")
    return
  }
  // Also drop items without a guid to avoid duplicates.
  // (SimplePie generates guids if not found in a feed.)
  if (!req.body.guid) {
    res.status(400).send("guid required")
    return
  }

  const now = Date.now()

  // Request deduplication - if same request is already processing
  const itemKey = `${req.body.url}_${req.body.guid}`
  if (pendingRequests.has(itemKey)) {
    res.status(202).json({status: "processing", duplicate: true})
    return
  }

  // Mark as processing
  pendingRequests.set(itemKey, now)
  if (!user.is) {
    pendingRequests.delete(itemKey)
    res.status(500).send("Host error")
    return
  }

  if (req.body.timestamp < now - TWO_WEEKS) {
    // Ignore items that are older than 2 weeks.
    pendingRequests.delete(itemKey)
    res.end()
    return
  }

  const data = {
    title: req.body.title ?? "",
    content: req.body.content ?? "",
    author: req.body.author ?? "",
    permalink: req.body.permalink ?? "",
    guid: req.body.guid,
    timestamp: req.body.timestamp,
    url: req.body.url,
  }
  const enclosure = mapEnclosure(req.body.enclosure)
  const category = mapCategory(req.body.category)
  if (enclosure) data.enclosure = enclosure
  if (category) data.category = category
  const dayKey = day(req.body.timestamp)

  // Content hash cache check - avoid processing if data hasn't changed
  const contentHash = createContentHash(data)
  const cachedHash = contentHashCache.get(itemKey)

  if (
    cachedHash &&
    cachedHash.hash === contentHash &&
    now - cachedHash.timestamp < TWO_WEEKS
  ) {
    // Content hasn't changed, skip processing
    pendingRequests.delete(itemKey)
    res.status(200).json({status: "unchanged", cached: true})
    return
  }

  // Throttle to avoid CPU spikes. Only other pending requests count, so an
  // idle server doesn't delay items.
  const pendingDelay = (pendingRequests.size - 1) * 200
  const systemDelay =
    processingStats.currentDelay > 0
      ? Math.min(processingStats.currentDelay, 10000)
      : 0
  const totalThrottle = Math.min(pendingDelay + systemDelay, 60000)

  if (totalThrottle > 0) {
    await new Promise(resolve => setTimeout(resolve, totalThrottle))
  }

  // Log when content hash has changed and requires queue processing
  if (cachedHash) {
    console.log(
      `[CONTENT-CHANGE] ${req.body.url} guid:${req.body.guid} - hash changed, queuing for processing`,
    )
  } else {
    console.log(
      `[CONTENT-NEW] ${req.body.url} guid:${req.body.guid} - new item, queuing for processing`,
    )
  }

  // Update content hash cache for future change detection
  contentHashCache.set(itemKey, {
    hash: contentHash,
    timestamp: now,
  })

  // Items are written straight away, and their images fill in once stored.
  const sources = rewriteImages(data)
  if (await processItem(data, dayKey, itemKey, res)) {
    queueMedia(user, itemPath(data.url, dayKey, data.guid), sources).catch(
      err => console.log("Error queuing media:", err),
    )
  }

  const processingTime = Date.now() - startTime - totalThrottle

  // Update performance statistics
  requestStats.totalRequests++
  requestStats.averageTime =
    (requestStats.averageTime * (requestStats.totalRequests - 1) +
      processingTime) /
    requestStats.totalRequests
})

app.post("/private/update-feed-limit", async (req, res) => {
  const code = req.body.code
  if (!code) {
    res.status(400).send("code required")
    return
  }
  const limit = req.body.limit
  if (!limit) {
    res.status(400).send("limit required")
    return
  }
  if (!user.is) {
    res.status(500).send("Host error")
    return
  }

  const account = await user.get("accounts").next(code)
  if (!account) {
    res.status(404).send("Account not found")
    return
  }
  if (account.validate) {
    res.status(400).send("Email not validated")
    return
  }

  await user.get("accounts").next(code).put({feeds: limit})
  res.end()
})

// Express 5 needs a named wildcard, and {*splat} also matches the root path.
app.get("/{*splat}", (req, res) => {
  res.sendFile(path.join(dirname, "../browser/build/index.html"))
})

const port = process.env.PORT || 3000
app.listen(port, () => console.log(`rsstream running on port ${port}`))

// Direct processing function (no queue). Returns true when the item is saved.
async function processItem(data, dayKey, itemKey, res) {
  const startTime = Date.now()

  try {
    // Use Promise.all for parallel operations with timing
    const [saveErr] = await Promise.allSettled([
      timeDbOperation(cb => {
        user
          .get("feedItems")
          .next(data.url)
          .next(dayKey)
          .next(data.guid)
          .put(JSON.stringify(data), cb)
      }, `save-item-${data.url}`),
      timeDbOperation(cb => {
        const remove = {
          guid: data.guid,
          url: data.url,
        }
        user.get("remove").next(dayKey).put(remove, true, cb)
      }, `track-cleanup-${dayKey}`),
    ])

    const processingTime = Date.now() - startTime
    // Update processing statistics
    processingStats.totalProcessed++
    processingStats.averageProcessingTime =
      (processingStats.averageProcessingTime *
        (processingStats.totalProcessed - 1) +
        processingTime) /
      processingStats.totalProcessed
    processingStats.lastProcessedTime = processingTime

    // Calculate delay based on processing time
    if (processingTime > processingStats.delayThreshold) {
      processingStats.currentDelay = Math.max(
        processingStats.currentDelay,
        processingTime - processingStats.delayThreshold,
      )
    } else {
      // Reduce delay when processing is fast
      processingStats.currentDelay = Math.max(
        0,
        processingStats.currentDelay - 100,
      )
    }

    if (saveErr.status === "rejected" || saveErr.value) {
      console.log(
        "Error saving item:",
        saveErr.status === "rejected" ? saveErr.reason : saveErr.value,
      )
      res.status(500).send("Error saving item")
      return false
    }

    res.end()
    // Schedule cleanup for later to avoid blocking the response
    setImmediate(() => scheduleCleanup(user, Date.now() - TWO_WEEKS))
    return true
  } catch (error) {
    console.log("Error processing item:", error)
    res.status(500).send("Error processing item")
    return false
  } finally {
    // Clean up pending request
    pendingRequests.delete(itemKey)
  }
}

// Helper function to time database operations
function timeDbOperation(operation, operationName = "db-op") {
  return new Promise((resolve, reject) => {
    const startTime = Date.now()

    operation((err, result) => {
      const endTime = Date.now()
      const duration = endTime - startTime

      // Update DB stats
      dbStats.totalOps++
      dbStats.averageDbTime =
        (dbStats.averageDbTime * (dbStats.totalOps - 1) + duration) /
        dbStats.totalOps

      if (err) {
        dbStats.errorCount++
        console.log(`[DB-ERROR] ${operationName}: ${err} (${duration}ms)`)
        reject(err)
      } else {
        if (duration > 2000) {
          // Log slow DB operations over 2 seconds
          dbStats.slowOps++
          console.log(`[DB-SLOW] ${operationName}: ${duration}ms`)
        }
        resolve(result)
      }
    })
  })
}

// Called by holster-router once the host account has logged in.
async function authenticated() {
  activitySince = await user.get("activitySince")
  if (!activitySince) {
    activitySince = Date.now()
    await user.get("activitySince").put(activitySince)
  }

  // Listen to each account's groups so a returning user's feeds are resumed
  // as soon as they read a group. Accounts without feeds are skipped, since
  // reading their missing groups would wait on every connected client. The
  // nested listener runs this again when an account's subscribed count
  // changes.
  const listening = new Set()
  user.get("accounts").on(
    accounts => {
      if (!accounts) return

      for (const [code, account] of Object.entries(accounts)) {
        if (!account?.pub || !account.subscribed || listening.has(code)) {
          continue
        }

        listening.add(code)
        user
          .get([account.pub, "public"])
          .next("groups")
          .on(
            groups =>
              groupsUpdated(user, code, account, groups, activitySince).catch(
                err => console.log("Error resuming feeds:", err),
              ),
            true,
            {nested: true},
          )
      }
    },
    true,
    {nested: true},
  )

  const updateFeeds = () =>
    updatePausedFeeds(user, activitySince).catch(err =>
      console.log("Error updating paused feeds:", err),
    )
  updateFeeds()
  setInterval(updateFeeds, 86400000)

  startMedia(user, MEDIA_FILE).catch(err =>
    console.log("Error starting media:", err),
  )
}
