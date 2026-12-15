import SEA from "@mblaney/holster/src/sea.js"

// A user's subscriptions, and group names and feeds, are encrypted with their
// data key, so only they and the host can read them. Encrypted values are
// stored as SEA's own objects, which holster keeps as child nodes, so
// listeners on them need {nested: true}. Entries in the old plain format are
// still read, and are converted when they're next written.
//
// Feeds are keyed by an id from one iteration of SEA.work, which is an HMAC
// keyed with the data key, so the id is the same each time but can't be
// matched to the url without the key.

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

// Bookmarks aren't encrypted. Each is keyed by guid, with the item as JSON,
// since items have lists, and media holding the host's meta for each media
// id the item uses. The meta's blob rel keeps the file on the relay for the
// reader after the host removes its own copy.

// Returns bookmarked items keyed by guid, each with its media.
export function readBookmarks(entries) {
  const bookmarks = {}
  for (const [guid, value] of Object.entries(entries ?? {})) {
    if (!guid || guid === "_" || typeof value?.item !== "string") continue

    try {
      bookmarks[guid] = {...JSON.parse(value.item), media: value.media ?? {}}
    } catch (err) {
      console.error(err)
    }
  }
  return bookmarks
}

export async function saveBookmark(user, host, item) {
  const media = {}
  for (const id of Object.values(itemMediaIds(item)).flat()) {
    const meta = await user.get([host, "media"]).next(id).next("meta")
    if (meta?.blob) media[id] = meta
  }
  const {media: _, ...rest} = item
  const bookmark = {item: JSON.stringify(rest)}
  // Holster doesn't store an empty node.
  if (Object.keys(media).length > 0) bookmark.media = media
  await user.get("public").next("bookmarks").next(item.guid).put(bookmark)
}

// Adds media the host stored after the item was bookmarked.
export async function saveBookmarkMedia(user, guid, id, meta) {
  await user
    .get("public")
    .next("bookmarks")
    .next(guid)
    .next("media")
    .next(id)
    .put(meta)
}

export async function removeBookmark(user, guid) {
  await user.get("public").next("bookmarks").next(guid).put(null)
}

// Converts bookmarks in older formats, encrypted ones and JSON strings, and
// removes the encrypted media copies they used to keep.
export async function convertBookmarks(user, host, entries, dataKey) {
  let converted = false
  for (const [k, value] of Object.entries(entries ?? {})) {
    if (!k || k === "_" || !value || typeof value.item === "string") continue

    converted = true
    try {
      const item = value.ct
        ? await SEA.decrypt(value, dataKey)
        : typeof value === "string"
          ? JSON.parse(value)
          : null
      if (item?.guid) await saveBookmark(user, host, item)
      if (item?.guid !== k) {
        await user.get("public").next("bookmarks").next(k).put(null)
      }
    } catch (err) {
      console.error(err)
    }
  }
  if (!converted) return

  // Writing null when there are no copies would add the key.
  const copies = await user.get("public").next("media")
  if (copies) await user.get("public").next("media").put(null)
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

// A reader's track of audio and video is where they're up to in each, which
// is synced across their devices. It's keyed like feeds, by an id that can't
// be matched to the media without the data key.
export async function trackId(dataKey, mediaId) {
  const {epriv: id} = await SEA.work(dataKey.epriv, mediaId, 1)
  return id
}

export async function readTrack(user, dataKey, mediaId) {
  const id = await trackId(dataKey, mediaId)
  const enc = await user.get("public").next("track").next(id)
  return decryptTrack(enc, dataKey)
}

export async function decryptTrack(enc, dataKey) {
  return enc?.ct ? SEA.decrypt(enc, dataKey) : null
}

export async function saveTrack(user, dataKey, mediaId, track) {
  const id = await trackId(dataKey, mediaId)
  const enc = await SEA.encrypt(track, dataKey)
  await user.get("public").next("track").next(id).put(enc)
}
