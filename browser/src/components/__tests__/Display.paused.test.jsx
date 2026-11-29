import {describe, it, expect, beforeAll, vi} from "vitest"
import {render, screen, waitFor, fireEvent} from "@testing-library/react"
import Display from "../Display"
import {createTestUser} from "../../__tests__/setup"

const DAY = 86400000
const notice = /paused while you were away/i

describe("Display paused feeds notice", () => {
  let user

  beforeAll(async () => {
    user = await createTestUser()
  })

  const displayProps = () => ({
    user,
    host: "localhost",
    code: "test-code",
    dataKey: {epriv: "test-data-key"},
    mode: "light",
    setMode: vi.fn(),
    feeds: {},
    requestMoreHistory: vi.fn(),
    historyDayLoaded: 0,
    maxHistoryReached: false,
    requestDay: vi.fn(),
  })

  const addGroup = (name, read) =>
    user
      .get("public")
      .next("groups")
      .put(
        {
          name,
          feeds: {"https://example.com/feed": true},
          count: 0,
          latest: 0,
          text: "",
          author: "",
          timestamp: Date.now(),
          read,
        },
        true,
      )

  const openGroup = async name => {
    const {unmount} = render(<Display {...displayProps()} />)
    await waitFor(() => expect(screen.getByText(name)).toBeTruthy(), {
      timeout: 5000,
    })
    fireEvent.click(screen.getByText(name))
    return unmount
  }

  it("tells a returning user their feeds were paused", async () => {
    await addGroup("Away Group", Date.now() - 31 * DAY)
    const unmount = await openGroup("Away Group")

    await waitFor(() => expect(screen.getByText(notice)).toBeTruthy())
    unmount()
  }, 20000)

  it("doesn't show the notice to a recent reader, and records the read", async () => {
    // The previous test's open recorded a new read, so this account is now
    // recent as well.
    await addGroup("Recent Group", Date.now() - DAY)
    const before = Date.now()
    const unmount = await openGroup("Recent Group")

    await waitFor(async () => {
      const groups = await user.get("public").next("groups")
      const recent = Object.values(groups).find(g => g?.name === "Recent Group")
      expect(recent.read).toBeGreaterThanOrEqual(before)
    })
    expect(screen.queryByText(notice)).toBeNull()
    unmount()
  }, 20000)
})
