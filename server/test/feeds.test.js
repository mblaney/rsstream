import assert from "node:assert/strict"
import {randomBytes} from "node:crypto"
import {describe, test} from "node:test"
import {Server} from "mock-socket"
import SEA from "@mblaney/holster/src/sea.js"
import {
  INACTIVE_PERIOD,
  accountFeeds,
  groupsUpdated,
  updatePausedFeeds,
} from "../feeds.js"
import {startHolster, startServer} from "./helpers.js"

describe("feeds", async () => {
  const peer = "ws://localhost:9461"
  const {user: host} = await startHolster("host", {wss: new Server(peer)})
  const {user: alice} = await startHolster("alice", {peers: [peer]})

  // Dobrado's feed actions, which pause and resume feeds.
  const requests = []
  process.env.ADD_FEED_URL = await startServer((req, res) => {
    let body = ""
    req.on("data", chunk => (body += chunk))
    req.on("end", () => {
      const params = new URLSearchParams(body)
      assert.equal(params.get("id"), "test-id")
      assert.equal(params.get("key"), "test-key")
      requests.push(`${params.get("action")} ${params.get("xmlUrl")}`)
      res.end(JSON.stringify({done: true}))
    })
  })
  process.env.ADD_FEED_ID = "test-id"
  process.env.ADD_FEED_API_KEY = "test-key"

  // The data key is shared the same way holster-router does it.
  const code = "alice-code"
  const account = {pub: alice.is.pub, epub: alice.is.epub, subscribed: 3}
  const key = randomBytes(32).toString("base64")
  const secret = await SEA.secret(account, host.is)
  await host
    .get("shared")
    .next("data_key")
    .next(code)
    .put(await SEA.encrypt(key, secret))
  await host.get("accounts").next(code).put(account)

  // One encrypted subscription, one old plain one and one removed.
  const encrypted = await SEA.encrypt({url: "https://a.com/feed"}, {epriv: key})
  await alice.get("public").next("feeds").next("opaque-id").put(encrypted)
  await alice
    .get("public")
    .next("feeds")
    .next("https://b.com/feed")
    .put({title: "B"})
  await alice
    .get("public")
    .next("feeds")
    .next("https://c.com/feed")
    .put({title: ""})

  await host.get("feeds").put({
    "https://a.com/feed": {title: "A", paused: true},
    "https://b.com/feed": {title: "B", paused: false},
    "https://c.com/feed": {title: "C", paused: false},
    // Removed from Dobrado.
    "https://d.com/feed": {title: "", paused: false},
  })
  const paused = async url => (await host.get("feeds").next(url)).paused

  test("reads an account's encrypted and plain subscriptions", async () => {
    const urls = await accountFeeds(host, code, account)
    assert.deepEqual(urls.sort(), ["https://a.com/feed", "https://b.com/feed"])
  })

  test("pauses feeds no active account wants and resumes the rest", async () => {
    requests.length = 0
    await updatePausedFeeds(host, Date.now())

    assert.deepEqual(requests.sort(), [
      "pause-feed https://c.com/feed",
      "resume-feed https://a.com/feed",
    ])
    assert.equal(await paused("https://a.com/feed"), false)
    assert.equal(await paused("https://b.com/feed"), false)
    assert.equal(await paused("https://c.com/feed"), true)
  })

  test("resumes an account's feeds when it returns", async () => {
    await host.get("feeds").next("https://a.com/feed").put({paused: true})
    requests.length = 0
    const now = Date.now()
    const since = now - 2 * INACTIVE_PERIOD

    // The first call only records where the account is up to.
    const away = now - INACTIVE_PERIOD - 1000
    await groupsUpdated(host, code, account, {g: {read: away}}, since)
    assert.deepEqual(requests, [])

    await groupsUpdated(host, code, account, {g: {read: now}}, since)
    assert.deepEqual(requests, ["resume-feed https://a.com/feed"])
    assert.equal(await paused("https://a.com/feed"), false)
  })

  test("doesn't count an inactive account's subscriptions", async () => {
    requests.length = 0
    const code = "inactive-code"
    const now = Date.now()
    const old = now - INACTIVE_PERIOD - 1000
    await groupsUpdated(host, code, account, {g: {read: old}}, old)
    await host.get("accounts").next(code).put(account)
    // Only the inactive account, so nothing is wanted.
    await host.get("accounts").next("alice-code").put({subscribed: 0})

    await updatePausedFeeds(host, now)
    assert.deepEqual(requests.sort(), [
      "pause-feed https://a.com/feed",
      "pause-feed https://b.com/feed",
    ])
  })
})
