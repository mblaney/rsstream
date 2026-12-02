import SEA from "@mblaney/holster/src/sea.js"

// A user's subscriptions, group names and feeds, and bookmarks are encrypted
// with their data key, so only they and the host can read them. Encrypted
// values are stored as SEA's own objects, which holster keeps as child nodes,
// so listeners on them need {nested: true}. Entries in the old plain format
// are still read, and are converted when they're next written.
//
// Feeds and bookmarks are keyed by an id from one iteration of SEA.work,
// which is an HMAC keyed with the data key, so the id is the same each time
// but can't be matched to the url or guid without the key.

// Returns the feeds a user is subscribed to, keyed by url.
export async function readFeeds(entries, dataKey) {
  const feeds = {}
  for (const [k, value] of Object.entries(entries ?? {})) {
    if (!k || k === "_" || !value) continue

    if (value.ct) {
      const feed = await SEA.decrypt(value, dataKey)
      if (feed) feeds[feed.url] = feed
      continue
    }
    // Old plain entries are keyed by url, and an empty title means removed.
    if (value.title !== "") feeds[k] = value
  }
  return feeds
}

export async function saveFeed(user, dataKey, url, data = {}) {
  const {epriv: id} = await SEA.work(dataKey.epriv, url, 1)
  const enc = await SEA.encrypt({...data, url}, dataKey)
  await user.get("public").next("feeds").next(id).put(enc)
  await removePlain(user, "feeds", url)
}

export async function removeFeed(user, dataKey, url) {
  const {epriv: id} = await SEA.work(dataKey.epriv, url, 1)
  await user.get("public").next("feeds").next(id).put(null)
  await removePlain(user, "feeds", url)
}

// Clears an old plain entry, but only when there is one, since writing null
// under a key that doesn't exist would make the key itself public.
async function removePlain(user, node, key) {
  const entries = await user.get("public").next(node)
  if (entries?.[key] === undefined) return

  await user.get("public").next(node).next(key).put(null)
}

// Returns a group in the old plain shape, with feeds as an object of urls.
export async function readGroup(group, dataKey) {
  if (!group) return group

  const {private: priv, preview, ...plain} = group
  const details = await SEA.decrypt(priv, dataKey)
  if (details) {
    plain.name = details.name
    plain.feeds = Object.fromEntries(details.feeds.map(url => [url, true]))
  }
  const latest = await SEA.decrypt(preview, dataKey)
  if (latest) {
    plain.text = latest.text
    plain.author = latest.author
  }
  return plain
}

// Returns data to put for a group. A name is encrypted together with the
// group's feeds, given as an array of urls, and text and author are
// encrypted together. The old plain fields are cleared when written.
export async function groupData(data, dataKey) {
  const {name, feeds, text, author, ...update} = data
  if (name !== undefined) {
    update.private = await SEA.encrypt({name, feeds: feeds ?? []}, dataKey)
    update.name = null
    update.feeds = null
  }
  if (text !== undefined || author !== undefined) {
    const preview = {text: text ?? "", author: author ?? ""}
    update.preview = await SEA.encrypt(preview, dataKey)
    update.text = null
    update.author = null
  }
  return update
}

// Returns bookmarked items keyed by guid.
export async function readBookmarks(entries, dataKey) {
  const bookmarks = {}
  for (const [k, value] of Object.entries(entries ?? {})) {
    if (!k || k === "_" || !value) continue

    if (value.ct) {
      const item = await SEA.decrypt(value, dataKey)
      if (item) bookmarks[item.guid] = item
      continue
    }
    // Old plain entries are JSON strings keyed by guid.
    try {
      bookmarks[k] = typeof value === "string" ? JSON.parse(value) : value
    } catch (err) {
      console.error(err)
    }
  }
  return bookmarks
}

export async function saveBookmark(user, dataKey, item) {
  const {epriv: id} = await SEA.work(dataKey.epriv, item.guid, 1)
  const enc = await SEA.encrypt(item, dataKey)
  await user.get("public").next("bookmarks").next(id).put(enc)
  await removePlain(user, "bookmarks", item.guid)
}

export async function removeBookmark(user, dataKey, guid) {
  const {epriv: id} = await SEA.work(dataKey.epriv, guid, 1)
  await user.get("public").next("bookmarks").next(id).put(null)
  await removePlain(user, "bookmarks", guid)
}

// Returns the ids in an enclosure's photo, audio or video, which are keys
// in a stored item and a list in a shown one. Old items have links instead.
function enclosureIds(value) {
  const ids = Array.isArray(value)
    ? value.map(v => (typeof v === "string" ? v : v?.id))
    : Object.keys(value ?? {})
  return ids.filter(id => id && !id.includes("://"))
}

// Returns the ids of the media stored by the host that an item uses, by
// type.
export function itemMediaIds(item) {
  const image = new Set()
  const audioVideo = new Set()
  const tags = /<(img|audio|video|source)\b[^>]*>/gi
  for (const [tag, name] of (item.content ?? "").matchAll(tags)) {
    const id = tag.match(/data-media-id="([^"]+)"/)?.[1]
    if (id) (name.toLowerCase() === "img" ? image : audioVideo).add(id)
    const poster = tag.match(/data-poster-id="([^"]+)"/)?.[1]
    if (poster) image.add(poster)
  }
  for (const id of enclosureIds(item.enclosure?.photo)) image.add(id)
  for (const kind of ["audio", "video"]) {
    for (const id of enclosureIds(item.enclosure?.[kind])) audioVideo.add(id)
  }
  return {image: [...image], audioVideo: [...audioVideo]}
}

// Bookmarks keep their own copies of the host's media, since the host deletes
// media once no feed items use it. Copies are stored the same way as the
// host's media, but encrypted, under ids that can't be matched to the host's.
export async function mediaCopyId(dataKey, id) {
  const {epriv} = await SEA.work(dataKey.epriv, id, 1)
  return epriv
}

// Returns the data in a media node's chunks in order.
export function chunkData(chunks) {
  return Object.keys(chunks ?? {})
    .filter(idx => chunks[idx])
    .sort((a, b) => a - b)
    .map(idx => chunks[idx])
}

// Copies media stored by the host for a bookmark. Returns false when the host
// doesn't have it.
export async function copyMedia(user, host, dataKey, id) {
  const meta = await user.get([host, "media"]).next(id).next("meta")
  if (!meta?.mimeType) return false

  const chunks = await user.get([host, "media"]).next(id).next("chunks")
  const parts = chunkData(chunks)
  if (parts.length !== meta.chunkCount) return false

  const copyId = await mediaCopyId(dataKey, id)
  for (const [idx, chunk] of parts.entries()) {
    const enc = await SEA.encrypt(chunk.data, dataKey)
    await user
      .get("public")
      .next("media")
      .next(copyId)
      .next("chunks")
      .next(idx)
      .put(enc)
  }
  const enc = await SEA.encrypt(meta, dataKey)
  await user.get("public").next("media").next(copyId).next("meta").put(enc)
  return true
}

// A reader's track of audio and video is where they're up to in each, which
// is synced across their devices. It's keyed like bookmarks, by an id that
// can't be matched to the media without the data key.
export async function readTrack(user, dataKey, mediaId) {
  const {epriv: id} = await SEA.work(dataKey.epriv, mediaId, 1)
  const enc = await user.get("public").next("track").next(id)
  return enc?.ct ? SEA.decrypt(enc, dataKey) : null
}

export async function saveTrack(user, dataKey, mediaId, track) {
  const {epriv: id} = await SEA.work(dataKey.epriv, mediaId, 1)
  const enc = await SEA.encrypt(track, dataKey)
  await user.get("public").next("track").next(id).put(enc)
}

export async function removeMediaCopy(user, dataKey, id) {
  const copyId = await mediaCopyId(dataKey, id)
  await user.get("public").next("media").next(copyId).put(null)
}
