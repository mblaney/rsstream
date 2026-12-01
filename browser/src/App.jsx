import {useCallback, useEffect, useMemo, useRef, useState} from "react"
import {BrowserRouter, Routes, Route, Navigate} from "react-router-dom"
import Holster from "@mblaney/holster/src/holster.js"
import {red} from "@mui/material/colors"
import {ThemeProvider, createTheme} from "@mui/material/styles"
import RssFeedIcon from "@mui/icons-material/RssFeed"
import CssBaseline from "@mui/material/CssBaseline"
import GlobalStyles from "@mui/material/GlobalStyles"
import {
  Login,
  Register,
  Signup,
  ValidateEmail,
  ResetPassword,
  UpdatePassword,
  useAccountSync,
  useDataKey,
  baseStyleOverrides,
} from "@mblaney/holster-browser"
import Display from "./components/Display"
import DebugPanel from "./components/DebugPanel"
import FormLayout from "./components/FormLayout"
import Help from "./components/Help"
import AppSettings from "./components/AppSettings"
import {PlayerProvider} from "./components/PinnedPlayer.jsx"
import {logEvent} from "./utils/debugEvents"
import {readBookmarks, readFeeds, removeFeed} from "./utils/userData.js"

// If on localhost assume Holster is directly available and use the default
// settings, otherwise assume a secure connection is required.
let peers
if (window.location.hostname !== "localhost") {
  peers = ["wss://" + window.location.hostname]
}

const holster = Holster({peers: peers, secure: true, indexedDB: true})

function deserializeDayItems(dayItems) {
  if (!dayItems) return null
  const result = {}
  for (const [key, value] of Object.entries(dayItems)) {
    if (key === "_empty") continue
    result[key] = typeof value === "string" ? JSON.parse(value) : value
  }
  return Object.keys(result).length > 0 ? result : null
}

// Returns feeds with a day's items set for url.
function withDayItems(f, url, dayKey, items) {
  const feed = f[url] || {url: "", title: "", image: ""}
  return {
    ...f,
    [url]: {...feed, items: {...feed.items, [dayKey]: items}},
  }
}

// This provides access to the API via the console.
window.holster = holster

const user = holster.user()
user.recall()

const params = new URLSearchParams(window.location.search)

const appBar = {
  name: "RSStream",
  icon: RssFeedIcon,
  iconSx: theme => ({...theme.applyStyles("dark", {color: red[900]})}),
  menuItems: [
    {label: "Groups", onClick: () => (window.location = "/")},
    {label: "Settings", onClick: () => (window.location = "/settings")},
    {label: "Help", onClick: () => (window.location = "/help")},
  ],
}

const App = () => {
  const getCurrentDay = () => {
    const t = new Date()
    return Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate())
  }

  const [host, setHost] = useState(() => {
    return localStorage.getItem("host") || ""
  })
  const [code] = useState(() => {
    return sessionStorage.getItem("code") || localStorage.getItem("code") || ""
  })
  const [mode, setMode] = useState(() => {
    return sessionStorage.getItem("mode") || "light"
  })
  const loggedIn = !!user.is
  const [feeds, setFeeds] = useState({})
  const [bookmarkItems, setBookmarkItems] = useState({})
  const [backgroundIndex, setBackgroundIndex] = useState(0)
  // The days each feed has items on, newest first, from feedDays on the host.
  const [feedDays, setFeedDays] = useState({})
  // The days of history loaded for each feed, and how many times history has
  // been loaded for all the feeds.
  const loadedDaysRef = useRef({})
  const [historyRound, setHistoryRound] = useState(0)
  const [historyDayLoaded, setHistoryDayLoaded] = useState(0)
  const [pendingHistoryRequest, setPendingHistoryRequest] = useState(true)
  const [feedsLoaded, setFeedsLoaded] = useState(false)
  const [hostFeedsProcessed, setHostFeedsProcessed] = useState(false)
  const [debugMode, setDebugMode] = useState(false)
  const [currentDay, setCurrentDay] = useState(getCurrentDay)
  const feedUrlsRef = useRef([])

  useEffect(() => {
    const handler = e => {
      if (e.ctrlKey && e.shiftKey && e.key === "D") {
        setDebugMode(d => !d)
      }
    }
    window.addEventListener("keydown", handler)
    return () => window.removeEventListener("keydown", handler)
  }, [])

  // Roll over the current day at UTC midnight so item listeners re-register
  // for the new day's data.
  useEffect(() => {
    const tomorrow = new Date()
    tomorrow.setUTCHours(24, 0, 0, 0)
    const id = setTimeout(
      () => setCurrentDay(getCurrentDay()),
      tomorrow - Date.now() + 100,
    )
    return () => clearTimeout(id)
  }, [currentDay])

  const theme = useMemo(
    () =>
      createTheme({
        palette: {
          mode,
          primary: {
            main: red[900],
          },
          secondary: {
            main: red[500],
          },
        },
        components: {
          MuiCssBaseline: {
            styleOverrides: {
              ...baseStyleOverrides,
              // Feed items often have content wider than the page.
              p: {overflow: "hidden"},
            },
          },
          MuiDivider: {
            styleOverrides: {
              root: {
                color: red[900],
              },
            },
          },
        },
      }),
    [mode],
  )

  // Fetch host public key if needed
  useEffect(() => {
    if (!host) {
      fetch(`${window.location.origin}/host-public-key`).then(res => {
        if (res.ok) res.text().then(key => setHost(key))
      })
    } else {
      localStorage.setItem("host", host)
    }
  }, [host])

  // Listen to account updates
  const accountsReady = useAccountSync(holster, user, host, code)
  // Encrypts the user's own data, see utils/userData.js.
  const dataKey = useDataKey(holster, user, host, code)

  // Listen to feeds setup
  useEffect(() => {
    if (!host || !loggedIn || !code || !dataKey) return

    const feedHandlers = new Map() // Track feed listener callbacks
    const itemHandlers = new Map() // Track item listener callbacks
    const dayHandlers = new Map() // Track feed day listener callbacks
    const staggerTimeouts = [] // Track pending stagger timeouts for cleanup

    const setupFeedsListener = userFeeds => {
      // Store user-specific feed metadata (defaultGroup etc.) in app state so
      // child components can use appFeeds directly without their own Holster
      // listeners.
      setFeeds(f => {
        const updated = {...f}
        for (const [url, feed] of Object.entries(userFeeds)) {
          if (!url || !feed) continue
          updated[url] = {
            ...(updated[url] || {}),
            defaultGroup: feed.defaultGroup ?? "",
          }
        }
        return updated
      })

      // Get the list of active feeds for the user
      const userFeedUrls = Object.keys(userFeeds)

      // Only reset background processing when the feed URL list changes (feeds
      // added/removed), not metadata updates which also trigger this listener.
      const prevUrls = feedUrlsRef.current
      const urlListChanged =
        userFeedUrls.length !== prevUrls.length ||
        userFeedUrls.some(url => !prevUrls.includes(url))

      if (urlListChanged) {
        setHostFeedsProcessed(false)
        setBackgroundIndex(0)
        setHistoryRound(0)
      }

      // Remove listeners for feeds that are no longer active
      for (const [url, handler] of feedHandlers.entries()) {
        if (!userFeedUrls.includes(url)) {
          user.get([host, "feeds"]).next(url).off(handler)
          feedHandlers.delete(url)
        }
      }
      for (const [url, handler] of itemHandlers.entries()) {
        if (!userFeedUrls.includes(url)) {
          user.get([host, "feedItems"]).next(url).next(currentDay).off(handler)
          itemHandlers.delete(url)
        }
      }
      for (const [url, handler] of dayHandlers.entries()) {
        if (!userFeedUrls.includes(url)) {
          user.get([host, "feedDays"]).next(url).off(handler)
          dayHandlers.delete(url)
        }
      }

      // Set up listeners for each of the feeds, staggered to avoid
      // flooding the connection on cold start (no IndexedDB data).
      const settling = {count: 0}
      const settledUrls = new Set()
      let newFeedIndex = 0
      for (const url of userFeedUrls) {
        if (feedHandlers.has(url)) {
          continue // Already listening
        }

        // Feed details are public, so they're read from the host rather than
        // stored with the user's subscription.
        const feedHandler = hostFeed => {
          if (!hostFeed || !hostFeed.title) return

          // Update feed in local state
          setFeeds(f => ({
            ...f,
            [url]: {
              ...f[url],
              url: hostFeed.html_url,
              title: hostFeed.title,
              ...(hostFeed.image && {image: hostFeed.image}),
              description: hostFeed.description ?? "",
              language: hostFeed.language ?? "",
            },
          }))
          logEvent("FEED_UPDATED", {url, title: hostFeed.title})
        }

        // Listen for item updates for the current day
        const itemHandler = items => {
          if (!settledUrls.has(url)) {
            settledUrls.add(url)
            settling.count++
            if (settling.count === userFeedUrls.length) {
              setFeedsLoaded(true)
              logEvent("FEEDS_LOADED", {count: userFeedUrls.length})
            }
          }

          if (!items) return

          setFeeds(f => {
            const day = deserializeDayItems(items)
            const updated = withDayItems(f, url, currentDay, day)
            updated[url].updated = Date.now()
            return updated
          })
          logEvent("ITEMS_UPDATED", {
            url,
            day: currentDay,
            count: Object.keys(items).length,
          })
        }

        // The days the feed has items on, which history is loaded from.
        const dayHandler = days => {
          const keys = Object.entries(days ?? {})
            .filter(([, count]) => count)
            .map(([day]) => Number(day))
            .sort((a, b) => b - a)
          setFeedDays(d => ({...d, [url]: keys}))
        }

        // Register handlers in maps immediately to prevent duplicate setup,
        // but delay the actual .on() calls to stagger connection requests.
        feedHandlers.set(url, feedHandler)
        itemHandlers.set(url, itemHandler)
        dayHandlers.set(url, dayHandler)
        const staggerDelay = (newFeedIndex + 1) * 100
        newFeedIndex++
        const timeoutId = setTimeout(() => {
          // Skip if this feed was removed before the timeout fired
          if (!feedHandlers.has(url)) return
          user.get([host, "feeds"]).next(url).on(feedHandler, true)
          user
            .get([host, "feedItems"])
            .next(url)
            .next(currentDay)
            .on(itemHandler, true)
          user.get([host, "feedDays"]).next(url).on(dayHandler, true)
        }, staggerDelay)
        staggerTimeouts.push(timeoutId)
      }

      // Update feedUrlsRef for background loading
      feedUrlsRef.current = userFeedUrls
      if (urlListChanged) {
        setHostFeedsProcessed(true)
        logEvent("HOST_FEEDS_PROCESSED", {count: userFeedUrls.length})
      }
    }

    // Decrypting is async, so only the latest update is applied.
    let latestUpdate = 0
    const feedsListener = async entries => {
      const update = ++latestUpdate
      const userFeeds = await readFeeds(entries, dataKey)
      if (update === latestUpdate) setupFeedsListener(userFeeds)
    }
    // Nested since each subscription is an encrypted child node.
    user.get("public").next("feeds").on(feedsListener, true, {nested: true})

    return () => {
      // Cancel any pending stagger timeouts
      staggerTimeouts.forEach(id => clearTimeout(id))

      // Clean up all listeners
      user.get("public").next("feeds").off(feedsListener)

      for (const [url, handler] of feedHandlers.entries()) {
        user.get([host, "feeds"]).next(url).off(handler)
      }

      for (const [url, handler] of itemHandlers.entries()) {
        user.get([host, "feedItems"]).next(url).next(currentDay).off(handler)
      }

      for (const [url, handler] of dayHandlers.entries()) {
        user.get([host, "feedDays"]).next(url).off(handler)
      }
    }
  }, [host, loggedIn, code, currentDay, dataKey])

  // Handle feed removal
  useEffect(() => {
    if (!host || !loggedIn || !code || !dataKey) return

    const handleAllFeeds = async allFeeds => {
      if (!allFeeds) return

      // Feeds removed by the host have an empty title.
      const removed = Object.entries(allFeeds)
        .filter(([url, feed]) => url && feed?.title === "")
        .map(([url]) => url)
      if (removed.length === 0) return

      const entries = await user.get("public").next("feeds")
      const userFeeds = await readFeeds(entries, dataKey)
      for (const url of removed) {
        // If the user is still subscribed, remove their subscription now
        if (userFeeds[url]) {
          await removeFeed(user, dataKey, url).catch(console.error)

          // Remove from state
          setFeeds(f => {
            const newFeeds = {...f}
            delete newFeeds[url]
            return newFeeds
          })

          // Notify server to lower subscriber count
          try {
            const signedUrl = await holster.SEA.sign(url, user.is)
            const res = await fetch(
              `${window.location.origin}/remove-subscriber`,
              {
                method: "POST",
                headers: {
                  "Content-Type": "application/json;charset=utf-8",
                },
                body: JSON.stringify({code: code, url: signedUrl}),
              },
            )
            if (!res.ok) {
              console.error(res)
            }
          } catch (error) {
            console.error(error)
          }
        }
      }
    }

    user.get([host, "feeds"]).on(handleAllFeeds, true)

    return () => {
      user.get([host, "feeds"]).off(handleAllFeeds)
    }
  }, [host, loggedIn, code, dataKey])

  // History is done once every feed's days have been loaded. Today is loaded
  // by the item listeners.
  const historyDone = feedUrlsRef.current.every(url => {
    const loaded = loadedDaysRef.current[url]
    return feedDays[url]?.every(d => d === currentDay || loaded?.has(d))
  })
  // Set while a day is being fetched, so a change to feedDays doesn't start
  // another for the same feed.
  const fetchingRef = useRef(false)

  // Loads history one feed at a time, fetching the newest day from each feed's
  // days that hasn't been loaded yet. A round goes through every feed, and the
  // next round only starts when requested via requestMoreHistory.
  useEffect(() => {
    if (!hostFeedsProcessed || !feedsLoaded || !pendingHistoryRequest) return
    if (historyDone || fetchingRef.current) return

    const url = feedUrlsRef.current[backgroundIndex]
    if (!url) return

    // Move to the next feed, or finish the round once they've all had a turn.
    const next = () => {
      if (backgroundIndex + 1 < feedUrlsRef.current.length) {
        setBackgroundIndex(index => index + 1)
        return
      }

      setBackgroundIndex(0)
      setHistoryRound(round => round + 1)
      setHistoryDayLoaded(n => n + 1)
      // Auto-load 3 rounds before requiring scrollback to trigger more
      if (historyRound > 1) setPendingHistoryRequest(false)
    }

    const loaded = (loadedDaysRef.current[url] ??= new Set())
    const dayToFetch = (feedDays[url] ?? []).find(
      d => d !== currentDay && !loaded.has(d),
    )
    if (!dayToFetch) {
      next()
      return
    }

    loaded.add(dayToFetch)
    fetchingRef.current = true
    logEvent("BG_REQUEST", {url, day: new Date(dayToFetch).toDateString()})
    user
      .get([host, "feedItems"])
      .next(url)
      .next(dayToFetch, dayItems => {
        fetchingRef.current = false
        const items = deserializeDayItems(dayItems)
        logEvent("BG_RESPONSE", {
          url,
          day: new Date(dayToFetch).toDateString(),
          items: items ? Object.keys(items).length : null,
        })
        if (items) setFeeds(f => withDayItems(f, url, dayToFetch, items))
        next()
      })
  }, [
    hostFeedsProcessed,
    feedsLoaded,
    backgroundIndex,
    pendingHistoryRequest,
    historyRound,
    historyDone,
    feedDays,
    currentDay,
    host,
  ])

  const requestMoreHistory = useCallback(() => {
    setPendingHistoryRequest(true)
  }, [])

  // When the app becomes visible again, catch up on any feed items that may
  // have been missed while the browser throttled the background tab or while
  // the user was in another application.
  // Also updates currentDay in case midnight passed while hidden.
  useEffect(() => {
    if (!host || !loggedIn) return

    let catchUpTimer = null
    const catchUp = () => {
      // Advance the day if midnight passed while away.
      // getCurrentDay() is stable if the day hasn't changed, so this is safe.
      setCurrentDay(getCurrentDay())

      // Re-fetch today's items for all active feeds to catch up.
      const today = getCurrentDay()
      for (const url of feedUrlsRef.current) {
        user
          .get([host, "feedItems"])
          .next(url)
          .next(today, items => {
            if (!items) return
            setFeeds(f => {
              const day = deserializeDayItems(items)
              const updated = withDayItems(f, url, today, day)
              updated[url].updated = Date.now()
              return updated
            })
          })
      }
    }

    // Multiple events can fire together when returning to the app, so debounce
    // to avoid sending redundant wire requests for each event.
    const debouncedCatchUp = () => {
      clearTimeout(catchUpTimer)
      catchUpTimer = setTimeout(catchUp, 300)
    }

    // visibilitychange covers: tab switching, minimise/restore, mobile app switching.
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") debouncedCatchUp()
    }

    // focus covers: desktop PWA app switching where the window stays rendered
    // but loses focus (visibilitychange may not fire in that case).
    // pageshow covers: iOS PWA returning from background (more reliable than
    // visibilitychange on iOS, also fires from BFCache restores).
    // online covers: returning from offline / network reconnection.
    window.addEventListener("focus", debouncedCatchUp)
    window.addEventListener("pageshow", debouncedCatchUp)
    window.addEventListener("online", debouncedCatchUp)
    document.addEventListener("visibilitychange", handleVisibilityChange)
    return () => {
      clearTimeout(catchUpTimer)
      window.removeEventListener("focus", debouncedCatchUp)
      window.removeEventListener("pageshow", debouncedCatchUp)
      window.removeEventListener("online", debouncedCatchUp)
      document.removeEventListener("visibilitychange", handleVisibilityChange)
    }
  }, [host, loggedIn])

  useEffect(() => {
    if (!loggedIn || !dataKey) return

    // Decrypting is async, so only the latest update is applied.
    let latestUpdate = 0
    const handler = async items => {
      if (!items) return

      const update = ++latestUpdate
      const bookmarks = await readBookmarks(items, dataKey)
      if (update === latestUpdate) setBookmarkItems(bookmarks)
    }
    // Nested since each bookmark is an encrypted child node.
    user.get("public").next("bookmarks").on(handler, true, {nested: true})

    return () => {
      user.get("public").next("bookmarks").off(handler)
    }
  }, [loggedIn, dataKey])

  // Directly fetch a specific day for all given feed URLs. Used to pre-load
  // the day containing group.latest when a group's data arrives from Holster,
  // so the item is ready before the user opens the group.
  const requestDay = useCallback(
    (dayKey, feedUrls) => {
      if (!feedUrls || feedUrls.length === 0) return
      for (const url of feedUrls) {
        user
          .get([host, "feedItems"])
          .next(url)
          .next(dayKey, dayItems => {
            const items = deserializeDayItems(dayItems)
            if (!items) return

            setFeeds(f => withDayItems(f, url, dayKey, items))
          })
      }
    },
    [host],
  )

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <GlobalStyles
        styles={theme => ({
          a: {color: theme.palette.text.secondary},
          blockquote: {
            borderLeft: `4px solid ${theme.palette.divider}`,
            color: theme.palette.text.secondary,
            paddingLeft: theme.spacing(2),
            marginLeft: 0,
            marginRight: 0,
          },
        })}
      />
      <BrowserRouter>
        <div
          style={debugMode ? {height: "60vh", overflowY: "auto"} : undefined}
        >
          <PlayerProvider user={user} host={host} dataKey={dataKey}>
            <Routes>
              <Route
                path="/signup"
                element={
                  <FormLayout
                    loggedIn={!!user.is}
                    mode={mode}
                    setMode={setMode}
                    appBar={appBar}
                  >
                    <Signup user={user} />
                  </FormLayout>
                }
              />
              <Route
                path="/register"
                element={
                  <FormLayout
                    loggedIn={!!user.is}
                    mode={mode}
                    setMode={setMode}
                    appBar={appBar}
                  >
                    <Register user={user} />
                  </FormLayout>
                }
              />
              <Route
                path="/login"
                element={
                  <FormLayout
                    loggedIn={!!user.is}
                    mode={mode}
                    setMode={setMode}
                    appBar={appBar}
                  >
                    <Login user={user} host={host} />
                  </FormLayout>
                }
              />
              <Route
                path="/validate-email"
                element={
                  <FormLayout
                    loggedIn={!!user.is}
                    mode={mode}
                    setMode={setMode}
                    appBar={appBar}
                  >
                    <ValidateEmail
                      code={params.get("code")}
                      validate={params.get("validate")}
                    />
                  </FormLayout>
                }
              />
              <Route
                path="/reset-password"
                element={
                  <FormLayout
                    loggedIn={!!user.is}
                    mode={mode}
                    setMode={setMode}
                    appBar={appBar}
                  >
                    <ResetPassword loggedIn={!!user.is} />
                  </FormLayout>
                }
              />
              <Route
                path="/update-password"
                element={
                  <FormLayout
                    loggedIn={!!user.is}
                    mode={mode}
                    setMode={setMode}
                    appBar={appBar}
                  >
                    <UpdatePassword
                      user={user}
                      loggedIn={!!user.is}
                      current={params.get("username")}
                      code={params.get("code")}
                      reset={params.get("reset")}
                    />
                  </FormLayout>
                }
              />
              <Route
                path="/settings"
                element={
                  user.is ? (
                    <AppSettings
                      user={user}
                      host={host}
                      code={code}
                      mode={mode}
                      setMode={setMode}
                      appBar={appBar}
                    />
                  ) : (
                    <Navigate to="/login" />
                  )
                }
              />
              <Route
                path="/help"
                element={
                  <Help
                    loggedIn={user.is}
                    mode={mode}
                    setMode={setMode}
                    appBar={appBar}
                  />
                }
              />
              <Route
                path="/"
                element={
                  user.is ? (
                    <Display
                      user={user}
                      host={host}
                      code={code}
                      dataKey={dataKey}
                      mode={mode}
                      setMode={setMode}
                      appBar={appBar}
                      feeds={feeds}
                      feedsLoaded={feedsLoaded}
                      debugMode={debugMode}
                      requestMoreHistory={requestMoreHistory}
                      historyDayLoaded={historyDayLoaded}
                      maxHistoryReached={historyDone}
                      requestDay={requestDay}
                      bookmarkItems={bookmarkItems}
                    />
                  ) : (
                    <Help />
                  )
                }
              />
              <Route path="*" element={<Navigate to="/" />} />
            </Routes>
          </PlayerProvider>
        </div>
      </BrowserRouter>
      {debugMode && (
        <DebugPanel
          user={user}
          host={host}
          feeds={feeds}
          accountsReady={accountsReady}
          feedsLoaded={feedsLoaded}
          hostFeedsProcessed={hostFeedsProcessed}
          backgroundIndex={backgroundIndex}
          historyRound={historyRound}
          historyDone={historyDone}
        />
      )}
    </ThemeProvider>
  )
}

export default App
