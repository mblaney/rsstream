import fs from "node:fs/promises"
import http from "node:http"
import path from "node:path"
import {after} from "node:test"
import {fileURLToPath} from "node:url"
import Holster from "@mblaney/holster/src/holster.js"

const dirname = path.dirname(fileURLToPath(import.meta.url))

// Starts holster in a temporary directory and logs in as name. Pass wss to
// accept connections, or peers to connect to another instance. The directory
// is kept on the same device as radisk's temporary files, which are renamed
// into it.
export async function startHolster(name, opt = {}) {
  const dir = await fs.mkdtemp(path.join(dirname, "rsstream-test-"))
  after(() => fs.rm(dir, {recursive: true, force: true}))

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
