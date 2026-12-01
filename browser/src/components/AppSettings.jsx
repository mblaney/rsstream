import {useEffect, useState} from "react"
import {Settings} from "@mblaney/holster-browser"
import Link from "@mui/material/Link"
import Typography from "@mui/material/Typography"
import {buildDate} from "../utils/buildDate.js"

const AppSettings = ({user, host, code, mode, setMode, appBar}) => {
  const [account, setAccount] = useState(null)

  useEffect(() => {
    if (!user || !host || !code) return

    const updateAccount = acc => {
      if (acc) setAccount(acc)
    }

    user.get([host, "accounts"]).next(code).on(updateAccount, true)

    return () => {
      user.get([host, "accounts"]).next(code).off(updateAccount)
    }
  }, [user, host, code])

  return (
    <Settings
      user={user}
      mode={mode}
      setMode={setMode}
      appBar={{
        ...appBar,
        menuItems: [
          {label: "Groups", onClick: () => (window.location = "/")},
          {label: "Help", onClick: () => (window.location = "/help")},
        ],
      }}
      buildDate={buildDate}
    >
      {account && account.feeds && (
        <Typography sx={{m: 1}}>
          {(account.subscribed ?? 0) >= account.feeds ? (
            "No more feeds can be subscribed to"
          ) : (
            <>
              <strong>
                {account.feeds - (account.subscribed ?? 0)}/{account.feeds}
              </strong>{" "}
              feeds can be subscribed to
            </>
          )}
        </Typography>
      )}
      <Typography sx={{m: 1}}>
        <Link href="https://github.com/sponsors/mblaney">
          Sponsor the project
        </Link>{" "}
        to add more feeds
      </Typography>
    </Settings>
  )
}

export default AppSettings
