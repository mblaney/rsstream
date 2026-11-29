import {describe, it, expect, beforeAll, vi} from "vitest"
import {render, screen, waitFor} from "@testing-library/react"
import Display from "../Display"
import {createTestUser} from "../../__tests__/setup"
import {groupData} from "../../utils/userData.js"

const dataKey = {epriv: "test-data-key"}
const feeds = ["https://example.com/feed"]

describe("Display encrypted groups", () => {
  let user

  beforeAll(async () => {
    user = await createTestUser()
  })

  it("shows a group's encrypted name, and sees it change", async () => {
    const first = await groupData(
      {name: "First Name", feeds, count: 0, latest: 1, timestamp: 1},
      dataKey,
    )
    await user.get("public").next("groups").next("g1").put(first)

    render(
      <Display
        user={user}
        host="localhost"
        code="test-code"
        dataKey={dataKey}
        mode="light"
        setMode={vi.fn()}
        feeds={{}}
        requestMoreHistory={vi.fn()}
        historyDayLoaded={0}
        maxHistoryReached={false}
        requestDay={vi.fn()}
      />,
    )
    await waitFor(() => expect(screen.getByText("First Name")).toBeTruthy(), {
      timeout: 5000,
    })

    // Only the encrypted private field changes, which is a child node, so
    // this needs the nested listener.
    const second = await groupData({name: "Second Name", feeds}, dataKey)
    await user
      .get("public")
      .next("groups")
      .next("g1")
      .put({private: second.private})
    await waitFor(() => expect(screen.getByText("Second Name")).toBeTruthy(), {
      timeout: 5000,
    })
  }, 20000)
})
