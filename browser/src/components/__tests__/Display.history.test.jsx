import {describe, it, expect, beforeAll, vi} from "vitest"
import {act, render, screen, waitFor, fireEvent} from "@testing-library/react"
import Display from "../Display"
import {createTestUser} from "../../__tests__/setup"

describe("Display history", () => {
  let user

  beforeAll(async () => {
    user = await createTestUser()
  })

  it("stays in a group when going back from something above it", async () => {
    const name = "History Group"
    await user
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
        },
        true,
      )
    const {unmount} = render(
      <Display
        user={user}
        host="localhost"
        code="test-code"
        dataKey={{epriv: "test-data-key"}}
        mode="light"
        setMode={vi.fn()}
        feeds={{}}
        requestMoreHistory={vi.fn()}
        historyDayLoaded={0}
        maxHistoryReached={false}
        requestDay={vi.fn()}
      />,
    )
    // The app bar shows the group's name while it's open.
    const inGroup = () =>
      document.querySelector("header").textContent.includes(name)
    await waitFor(() => expect(screen.getByText(name)).toBeTruthy(), {
      timeout: 5000,
    })
    fireEvent.click(screen.getByText(name))
    await waitFor(() => expect(inGroup()).toBe(true))

    // Going back fires popstate a little later, which updates Display.
    const back = () =>
      act(async () => {
        window.history.back()
        await new Promise(resolve => setTimeout(resolve, 100))
      })

    // The image viewer adds an entry, and closing it goes back to the group.
    window.history.pushState({imageViewer: true}, "")
    await back()
    expect(inGroup()).toBe(true)

    // Going back again leaves the group.
    await back()
    expect(inGroup()).toBe(false)
    unmount()
  }, 20000)
})
