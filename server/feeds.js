import fetch from "node-fetch"
import SEA from "@mblaney/holster/src/sea.js"

// Feeds are paused in Dobrado when none of their subscribers have read a
// group for this long. Matches INACTIVE_PERIOD in browser Display.jsx.
export const INACTIVE_PERIOD = 2592000000

// Maps each account code to the newest read time across its groups.
const lastRead = new Map()
// Maps each account code to its data key. A key stays the same when it's
// re-shared after a password reset, so it can be kept.
const dataKeys = new Map()

// Returns Dobrado's settings, or null when they aren't set.
function dobrado() {
  const url = process.env.ADD_FEED_URL
  const id = process.env.ADD_FEED_ID
  const key = process.env.ADD_FEED_API_KEY
  return url && id && key ? {url, id, key} : null
}

function newestRead(groups) {
  const reads = Object.values(groups ?? {}).map(g => g?.read || 0)
  return Math.max(0, ...reads)
}

// activitySince is when activity tracking started, used for accounts that
// haven't read a group since then.
function inactive(read, now, activitySince) {
  return now - (read || activitySince) > INACTIVE_PERIOD
}

export async function groupsUpdated(
  user,
  code,
  account,
  groups,
  activitySince,
) {
  const read = newestRead(groups)
  const previous = lastRead.get(code)
  if (previous !== undefined && read <= previous) return

  lastRead.set(code, read)
  // The first call only records where the account is up to, since the
  // daily job already covers accounts that returned before a restart.
  if (previous === undefined || !inactive(previous, read, activitySince)) {
    return
  }

  console.log(`[ACTIVITY] account ${code} returned, resuming its feeds`)
  for (const url of await accountFeeds(user, code, account)) {
    const feed = await user.get("feeds").next(url)
    if (feed?.paused) await setPaused(user, url, false)
  }
}

// Returns the data key holster-router shares with an account, which the
// browser uses to encrypt its subscriptions. It's in SEA's pair format, the
// same as holster-browser's useDataKey.
async function dataKey(user, code, account) {
  if (dataKeys.has(code)) return dataKeys.get(code)

  const enc = await user.get("shared").next("data_key").next(code)
  if (!enc) return null

  const secret = await SEA.secret(account, user.is)
  const key = await SEA.decrypt(enc, secret)
  if (!key) return null

  dataKeys.set(code, {epriv: key})
  return dataKeys.get(code)
}

// Returns the feeds an account is subscribed to, matching readFeeds in the
// browser's utils/userData.js.
export async function accountFeeds(user, code, account) {
  const entries = await user.get([account.pub, "public"]).next("feeds")
  const key = await dataKey(user, code, account)
  const urls = []
  for (const [k, value] of Object.entries(entries ?? {})) {
    if (!k || k === "_" || !value) continue

    // Subscriptions are encrypted, and keyed by an opaque id.
    if (value.ct) {
      const feed = key && (await SEA.decrypt(value, key))
      if (feed?.url) urls.push(feed.url)
      continue
    }
    // Old plain entries are keyed by url, and an empty title means removed.
    if (value.title !== "") urls.push(k)
  }
  return urls
}

// Pauses feeds that no active account subscribes to, and resumes paused feeds
// that an active account subscribes to.
export async function updatePausedFeeds(user, activitySince) {
  if (!dobrado()) {
    console.log("Could not update paused feeds, env not set")
    return
  }

  const accounts = await user.get("accounts")
  const feeds = await user.get("feeds")
  if (!accounts || !feeds) return

  // Accounts one at a time, to avoid CPU spikes. Read times come from the
  // groups listeners, and an account they haven't reported yet counts as
  // active, which only delays pausing.
  const now = Date.now()
  const wanted = new Set()
  for (const [code, account] of Object.entries(accounts)) {
    if (!account?.pub || !account.subscribed) continue

    const read = lastRead.get(code)
    if (read !== undefined && inactive(read, now, activitySince)) continue

    for (const url of await accountFeeds(user, code, account)) wanted.add(url)
  }

  let paused = 0
  let resumed = 0
  for (const [url, feed] of Object.entries(feeds)) {
    // Feeds without a title have been removed from Dobrado.
    if (url === "_" || !feed?.title) continue

    if (wanted.has(url) && feed.paused) {
      await setPaused(user, url, false)
      resumed++
    } else if (!wanted.has(url) && !feed.paused) {
      await setPaused(user, url, true)
      paused++
    }
  }
  console.log(`[ACTIVITY] paused ${paused} feeds, resumed ${resumed} feeds`)
}

export async function setPaused(user, url, paused) {
  const settings = dobrado()
  if (!settings) return

  const action = paused ? "pause-feed" : "resume-feed"
  const res = await fetch(settings.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: `id=${settings.id}&key=${settings.key}&action=${action}&xmlUrl=${encodeURIComponent(url)}`,
  })
  const json = res.ok ? await res.json() : null
  if (!json?.done) {
    console.log(
      "Error from",
      settings.url,
      action,
      url,
      json?.error ?? res.statusText,
    )
    return
  }

  await user.get("feeds").next(url).put({paused})
}
