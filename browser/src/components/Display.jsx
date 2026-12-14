import {useCallback, useEffect, useReducer, useRef, useState} from "react"
import Alert from "@mui/material/Alert"
import Box from "@mui/material/Box"
import Typography from "@mui/material/Typography"
import {SearchAppBar} from "@mblaney/holster-browser"
import {init, reducer} from "../utils/reducer.js"
import {decodeEntities} from "../utils/format.js"
import {logEvent} from "../utils/debugEvents"
import {groupData, readGroup} from "../utils/userData.js"
import AddFeed from "./AddFeed"
import EditGroup from "./EditGroup"
import FeedList from "./FeedList"
import GroupList from "./GroupList"
import ItemList from "./ItemList"

// The server pauses feeds for accounts that haven't read a group for this
// long, matching INACTIVE_PERIOD in server/app.js.
const INACTIVE_PERIOD = 2592000000
// The history state for each of Display's views, such as an open group, so
// going back to one of them from something above it stays on that view.
// There's only one such entry, so going back from any view shows the group
// list.
const VIEW = {view: true}

const pushView = () => {
  if (window.history.state?.view) window.history.replaceState(VIEW, "")
  else window.history.pushState(VIEW, "")
}

const Display = ({
  user,
  host,
  code,
  dataKey,
  mode,
  setMode,
  appBar,
  feeds,
  feedsLoaded,
  debugMode,
  requestMoreHistory,
  historyDayLoaded,
  maxHistoryReached,
  requestDay,
  bookmarkItems,
}) => {
  const sortByLatest = (a, b) => b.latest - a.latest
  const [groups, updateGroup] = useReducer(reducer(sortByLatest), init)
  const [groupList, setGroupList] = useState(true)
  const [group, setGroup] = useState(null)
  const [currentGroup, setCurrentGroup] = useState("")
  const [message, setMessage] = useState("")
  const [feedsPaused, setFeedsPaused] = useState(false)
  const [searchQuery, setSearchQuery] = useState(() => {
    const params = new URLSearchParams(window.location.search)
    return params.get("search") || ""
  })
  const [feedList, setFeedList] = useState(false)
  const [addFeed, setAddFeed] = useState(false)
  // The app bar's text as it's typed, which searches the page that's shown.
  // Enter searches items instead, on the pages that show them.
  const [filter, setFilter] = useState("")
  const page = currentGroup
    ? "editGroup"
    : feedList
      ? addFeed
        ? "addFeed"
        : "newGroup"
      : group
        ? "group"
        : "groupList"
  const showsItems = page === "groupList" || page === "group"

  useEffect(() => {
    setFilter("")
  }, [page])
  const [groupsLoaded, setGroupsLoaded] = useState(false)
  const statsRef = useRef(new Map())
  const feedsRef = useRef(feeds)
  feedsRef.current = feeds // Update synchronously so child effects always see current feeds
  const groupRef = useRef(group)
  groupRef.current = group // sync so popstate handler sees current group
  const groupsRef = useRef(groups)

  const createGroup = () => {
    setGroupList(false)
    setCurrentGroup("")
    setFeedList(true)
    setAddFeed(false)
    setGroup(null)
    setMessage("")
    pushView()
  }

  const editGroup = groupId => {
    setGroupList(false)
    setCurrentGroup(groupId)
    setFeedList(false)
    setAddFeed(false)
    setGroup(null)
    setMessage("")
    pushView()
  }

  const createFeed = () => {
    setGroupList(false)
    setCurrentGroup("")
    setFeedList(true)
    setAddFeed(true)
    setGroup(null)
    setMessage("")
    pushView()
  }

  const showGroup = g => {
    setGroup(g)
    setSearchQuery("")
    pushView()
  }

  const showGroupList = useCallback(
    reset => {
      if (reset) {
        window.location = "/"
        return
      }

      // Removes the view's entry, and popstate then shows the group list.
      if (window.history.state?.view) {
        window.history.back()
        return
      }

      const leavingGroup = groupRef.current
      if (leavingGroup && user) {
        user
          .get("public")
          .next("groups")
          .next(leavingGroup.key)
          .put({count: 0, read: Date.now()}, err => {
            if (err) console.error(err)
          })
      }
      setGroupList(true)
      setCurrentGroup("")
      setFeedList(false)
      setAddFeed(false)
      setMessage("")
      setGroup(null)
      setSearchQuery("")
      window.scrollTo(0, 0)
    },
    [user],
  )

  useEffect(() => {
    // Keeps the entry's state, which says whether it's one of Display's views.
    const state = window.history.state
    if (searchQuery) {
      window.history.replaceState(
        state,
        "",
        `/?search=${encodeURIComponent(searchQuery)}`,
      )
    } else {
      window.history.replaceState(state, "", window.location.pathname)
    }
  }, [searchQuery])

  // The above functions are all display modes of this component and avoid
  // rendering so that the item list doesn't need re-mapping which is slow.
  // Going back to one of their entries, such as from the image viewer, stays
  // where it is.
  useEffect(() => {
    // Display starts on the group list, so a reload leaves no view's entry.
    if (window.history.state?.view) window.history.replaceState(null, "")

    const handler = event => {
      if (event.state?.view) return

      showGroupList(false)
    }
    window.addEventListener("popstate", handler)
    return () => window.removeEventListener("popstate", handler)
  }, [showGroupList])

  const resetGroup = useCallback(
    key => {
      if (!user || !key || !group) return

      // The server uses read to tell which accounts are active.
      user
        .get("public")
        .next("groups")
        .next(key)
        .put({count: 0, read: Date.now()}, err => {
          if (err) console.error(err)
        })
    },
    [user, group],
  )

  const setGroupStats = useCallback(
    async groupStats => {
      if (!user || !dataKey) return

      for (const [key, stats] of groupStats.entries()) {
        if (!key || !stats || stats.latest === 0) continue

        const update = await groupData(stats, dataKey)
        await user
          .get("public")
          .next("groups")
          .next(key)
          .put(update)
          .catch(console.error)
      }
    },
    [user, dataKey],
  )

  // Detect new items and update group stats whenever feeds or groups change.
  const checkForNewItems = useCallback(() => {
    if (!feedsLoaded) return

    const feeds = feedsRef.current
    const groups = groupsRef.current

    if (Object.keys(feeds).length === 0 || !groups || groups.all.length === 0)
      return

    // Collect new stats across all loaded days for each group.
    groups.all.forEach(g => {
      if (!g.feeds) return
      // Use the per-group stored latest as the baseline so items already counted
      // before a reload aren't re-counted, while still detecting items that are
      // new for this group but not for others.
      const groupLastCheck = g.latest || 0
      g.feeds.forEach(url => {
        const f = feeds[url]
        if (!f || !f.items) return

        for (const [, dayItems] of Object.entries(f.items)) {
          if (!dayItems) continue
          for (const [, item] of Object.entries(dayItems)) {
            if (!item || !item.timestamp) continue
            if (item.timestamp <= groupLastCheck) continue

            const tag = /(<([^>]+)>)/g
            const text = decodeEntities(
              item.title
                ? item.title.replace(tag, "")
                : item.content
                  ? item.content.replace(tag, "")
                  : "",
            )

            // Only overwrite stats for this group if this item is more recent.
            const current = statsRef.current.get(g.key)
            if (!current || item.timestamp >= current.latest) {
              statsRef.current.set(g.key, {
                count: current ? current.count + 1 : g.count + 1,
                latest: item.timestamp,
                author: item.author,
                timestamp: item.timestamp,
                text: text.length > 200 ? text.substring(0, 200) : text,
              })
            } else {
              statsRef.current.set(g.key, {
                ...current,
                count: current.count + 1,
              })
            }
          }
        }
      })
    })

    // Immediately update local state so subsequent calls use the new latest,
    // then persist to Holster.
    if (statsRef.current.size > 0) {
      for (const [key, stats] of statsRef.current.entries()) {
        updateGroup({key, ...stats})
        logEvent("GROUP_STATS_UPDATED", {
          group: key,
          latest: stats.latest,
          day: (() => {
            const t = new Date(stats.latest)
            return Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate())
          })(),
          text: stats.text ? stats.text.substring(0, 40) : "",
        })
      }
      setGroupStats(statsRef.current)
      statsRef.current = new Map()
    }
  }, [feedsLoaded, setGroupStats, updateGroup])

  // Re-run stats check whenever feeds or groups change.
  useEffect(() => {
    groupsRef.current = groups
    checkForNewItems()
  }, [feeds, groups, checkForNewItems])

  // Reset group unread count when group is selected, first checking whether
  // the user has been away long enough for their feeds to be paused.
  useEffect(() => {
    if (!group) return

    const reads = groupsRef.current.all.map(g => g.read || 0)
    const lastRead = Math.max(0, ...reads)
    if (lastRead && Date.now() - lastRead > INACTIVE_PERIOD) {
      setFeedsPaused(true)
    }
    resetGroup(group.key)
  }, [group, resetGroup])

  // Return to group list when the last bookmark is removed
  useEffect(() => {
    if (group?.bookmarks && Object.keys(bookmarkItems || {}).length === 0) {
      showGroupList()
    }
  }, [bookmarkItems, group, showGroupList])

  // Initial effect to set up the existing groups for the user.
  useEffect(() => {
    if (!user || !dataKey) return

    const update = (name, g) => {
      if (!name) return

      if (!g) {
        updateGroup({
          key: name,
          feeds: [],
          count: 0,
          latest: 0,
          text: "",
          author: "",
          timestamp: 0,
        })
        return
      }

      // Only include fields present in g so the reducer's merge preserves
      // existing values (e.g. feeds) when a partial update arrives.
      const groupUpdate = {key: name}
      let groupFeeds = null
      if (g.feeds) {
        groupFeeds = []
        for (const [url, add] of Object.entries(g.feeds)) {
          if (add) groupFeeds.push(url)
        }
        groupUpdate.feeds = groupFeeds
      }
      if (g.name !== undefined) groupUpdate.name = g.name
      if (g.bookmarks !== undefined) groupUpdate.bookmarks = g.bookmarks
      if (g.count !== undefined) groupUpdate.count = g.count
      if (g.showCount !== undefined) groupUpdate.showCount = g.showCount
      if (g.read !== undefined) groupUpdate.read = g.read

      // Don't revert latest/timestamp to older values — Holster may fire the
      // on handler with stale data (e.g. a resetGroup write delivering old
      // values) before checkForNewItems has persisted the new ones.
      const knownGroup = groupsRef.current.all.find(gr => gr.key === name)
      if (g.latest !== undefined && g.latest >= (knownGroup?.latest ?? 0)) {
        groupUpdate.latest = g.latest
      }
      if (g.text !== undefined) groupUpdate.text = g.text
      if (g.author !== undefined) groupUpdate.author = g.author
      if (
        g.timestamp !== undefined &&
        g.timestamp >= (knownGroup?.timestamp ?? 0)
      ) {
        groupUpdate.timestamp = g.timestamp
      }
      updateGroup(groupUpdate)
      const effectiveLatest =
        g.latest > 0 ? g.latest : (knownGroup?.latest ?? 0)
      const effectiveFeeds =
        groupFeeds && groupFeeds.length > 0
          ? groupFeeds
          : (knownGroup?.feeds ?? [])
      if (effectiveLatest > 0 && effectiveFeeds.length > 0) {
        const t = new Date(effectiveLatest)
        const latestDay = Date.UTC(
          t.getUTCFullYear(),
          t.getUTCMonth(),
          t.getUTCDate(),
        )
        requestDay(latestDay, effectiveFeeds)
      }
    }

    // Track per-group listeners for cleanup.
    const groupListeners = new Map()

    const groupsHandler = data => {
      if (!data) {
        setGroupsLoaded(true)
        return
      }

      for (const name of Object.keys(data)) {
        if (name === "_" || groupListeners.has(name)) continue

        // Decrypting is async, so only the latest update is applied.
        let latestCall = 0
        const handler = async g => {
          const call = ++latestCall
          const group = await readGroup(g, dataKey)
          if (call === latestCall) update(name, group)
        }
        groupListeners.set(name, handler)
        // Nested so changes to the encrypted fields are seen.
        user
          .get("public")
          .next("groups")
          .next(name)
          .on(handler, true, {nested: true})
      }
      setGroupsLoaded(true)
    }
    user.get("public").next("groups").on(groupsHandler, true)

    return () => {
      user.get("public").next("groups").off(groupsHandler)
      for (const [name, handler] of groupListeners.entries()) {
        user.get("public").next("groups").next(name).off(handler)
      }
    }
  }, [user, requestDay, dataKey])

  return (
    <>
      {user.is && (
        <SearchAppBar
          {...appBar}
          // Each page starts with an empty search.
          key={page}
          onHomeClick={() => showGroupList(false)}
          title={
            group
              ? group.name || "Untitled"
              : searchQuery
                ? "Search results"
                : ""
          }
          onTitleClick={() => group && editGroup(group.key)}
          onSearch={showsItems ? setSearchQuery : () => {}}
          onSearchChange={setFilter}
          searchQuery={searchQuery}
          searchPlaceholder={showsItems ? "Search…" : "Search feeds…"}
          showSearch={page !== "addFeed"}
          mode={mode}
          setMode={setMode}
          menuItems={[
            {label: "Add group", onClick: createGroup},
            {label: "Add feed", onClick: createFeed},
            {label: "Settings", onClick: () => (window.location = "/settings")},
            {label: "Help", onClick: () => (window.location = "/help")},
          ]}
        />
      )}
      {feedsPaused && (
        <Alert
          severity="info"
          sx={{m: 2}}
          onClose={() => setFeedsPaused(false)}
        >
          Your feeds have been paused while you were away and may take up to an
          hour to update.
        </Alert>
      )}
      {groupList && !group && !searchQuery && (
        <GroupList
          groups={groups}
          groupsLoaded={groupsLoaded}
          setGroup={showGroup}
          hasBookmarks={Object.keys(bookmarkItems || {}).length > 0}
          highlight={filter}
        />
      )}
      {currentGroup && (
        <EditGroup
          user={user}
          code={code}
          dataKey={dataKey}
          groups={groups}
          currentGroup={currentGroup}
          showGroupList={showGroupList}
          appFeeds={feeds}
          filter={filter}
        />
      )}
      {feedList && !addFeed && (
        <FeedList
          user={user}
          code={code}
          dataKey={dataKey}
          groups={groups}
          showGroupList={showGroupList}
          appFeeds={feeds}
          filter={filter}
        />
      )}
      {feedList && addFeed && (
        <AddFeed
          user={user}
          host={host}
          code={code}
          dataKey={dataKey}
          debugMode={debugMode}
        />
      )}
      <Box sx={{display: "flex", justifyContent: "center", p: 4}}>
        <Typography>{message}</Typography>
      </Box>
      {groupsLoaded && (
        <ItemList
          group={group}
          feeds={feeds}
          setMessage={setMessage}
          requestMoreHistory={requestMoreHistory}
          historyDayLoaded={historyDayLoaded}
          maxHistoryReached={maxHistoryReached}
          user={user}
          host={host}
          dataKey={dataKey}
          bookmarkItems={bookmarkItems}
          bookmarkGroup={groups.all.find(g => g.bookmarks) || null}
          searchQuery={searchQuery}
          filter={filter}
        />
      )}
    </>
  )
}

export default Display
