import fs from "node:fs/promises"
import http from "node:http"
import path from "node:path"
import {after} from "node:test"
import {fileURLToPath} from "node:url"
import {Server} from "mock-socket"
import Holster from "@mblaney/holster/src/holster.js"

const dirname = path.dirname(fileURLToPath(import.meta.url))
let nextServer = 0

// Starts holster in a temporary directory and logs in as name. Pass wss to
// accept connections, or peers to connect to another instance. The directory
// is kept on the same device as radisk's temporary files, which are renamed
// into it.
export async function startHolster(name, opt = {}) {
  // Without either, holster connects to a server on localhost:8765, which
  // could be a real one, so it's given a mock server of its own instead.
  if (!opt.wss && !opt.peers) {
    opt = {...opt, wss: new Server(`ws://test-${nextServer++}.invalid`)}
  }

  const dir = await fs.mkdtemp(path.join(dirname, "rsstream-test-"))
  // Radisk can still be writing as the directory is removed, so it's retried.
  after(() =>
    fs.rm(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}),
  )

  const holster = Holster({
    file: path.join(dir, "radata"),
    secure: true,
    ...opt,
  })
  const user = holster.user()
  await new Promise(resolve => user.create(name, "password", () => resolve()))
  await new Promise((resolve, reject) => {
    user.auth(name, "password", err =>
      err ? reject(new Error(err)) : resolve(),
    )
  })
  return {holster, user, dir}
}

// Starts a web server for the given handler and returns its address.
export async function startServer(handler) {
  const server = http.createServer(handler)
  await new Promise(resolve => server.listen(0, resolve))
  after(() => server.close())
  return `http://localhost:${server.address().port}`
}
