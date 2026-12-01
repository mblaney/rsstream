// Builds each feed's item counts and feedDays from the remove lists the two
// week cleanup kept, then removes the lists. Run it once, with the server
// stopped, from the server directory: node scripts/feed-days.js
//
// Feeds over the item limit have their oldest days removed by the server
// when their next item arrives, since that's where their media is released.
import http from "http"
import path from "path"
import Holster from "@mblaney/holster/src/holster.js"
import {countDay, saveItems, startItems} from "../items.js"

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
await startItems(path.join(process.cwd(), ".items.json"))

const remove = (await user.get("remove")) ?? {}
const days = new Map()
for (const [dayKey, list] of Object.entries(remove)) {
  for (const item of Object.values(list ?? {})) {
    if (!item?.url) continue

    if (!days.has(item.url)) days.set(item.url, new Set())
    days.get(item.url).add(Number(dayKey))
  }
}

let counted = 0
for (const [url, feedDays] of days) {
  for (const dayKey of feedDays) {
    await countDay(user, url, dayKey)
    counted++
  }
}
await saveItems()
console.log(`Counted ${counted} days for ${days.size} feeds`)

let failed = 0
for (const dayKey of Object.keys(remove)) {
  try {
    await user.get("remove").next(dayKey).put(null)
  } catch (err) {
    failed++
    console.log(`Couldn't remove the list for ${dayKey}:`, err.message)
  }
}
console.log(`Removed ${Object.keys(remove).length - failed} remove lists`)
process.exit(0)
