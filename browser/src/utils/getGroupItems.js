// Returns up to limit of the group's items from before from, newest first,
// from the days loaded for its feeds.
export function getGroupItems(group, feeds, from = Date.now(), limit = 10) {
  if (!group || !group.feeds || !feeds) {
    return []
  }

  const t = new Date(from)
  const fromDay = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate())
  const days = new Set()
  for (const feedUrl of group.feeds) {
    for (const day of Object.keys(feeds[feedUrl]?.items ?? {})) {
      if (Number(day) <= fromDay) days.add(Number(day))
    }
  }

  const items = []
  for (const currentDay of [...days].sort((a, b) => b - a)) {
    if (items.length >= limit) break

    // Collect all items from all feeds for the current day
    const dayItems = []
    for (const feedUrl of group.feeds) {
      const feedDayItems = feeds[feedUrl]?.items?.[currentDay]
      if (!feedDayItems) continue

      for (const [itemKey, item] of Object.entries(feedDayItems)) {
        if (!item || !item.timestamp) continue

        // Include items older than from
        if (item.timestamp < from) {
          dayItems.push({
            key: itemKey,
            feedUrl,
            day: currentDay,
            timestamp: item.timestamp,
          })
        }
      }
    }

    // Sort items from this day in descending order (newest first)
    dayItems.sort((a, b) => b.timestamp - a.timestamp)
    items.push(...dayItems)
  }

  return items.slice(0, limit)
}
