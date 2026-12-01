import parse from "html-react-parser"
import Avatar from "@mui/material/Avatar"
import Link from "@mui/material/Link"
import IconButton from "@mui/material/IconButton"
import ListItem from "@mui/material/ListItem"
import ListItemAvatar from "@mui/material/ListItemAvatar"
import ListItemButton from "@mui/material/ListItemButton"
import ListItemText from "@mui/material/ListItemText"
import CheckIcon from "@mui/icons-material/Check"
import DeleteIcon from "@mui/icons-material/Delete"
import PersonIcon from "@mui/icons-material/Person"
import {urlAvatar} from "../utils/avatar.js"
import {buildHighlighter, highlightText} from "../utils/highlight.jsx"
import {groupData, removeFeed} from "../utils/userData.js"

const Feed = ({
  user,
  code,
  dataKey,
  groups,
  currentGroup,
  feed,
  selected,
  selectFeed,
  highlight,
}) => {
  const deleteFeed = async feed => {
    if (!feed || !feed.key || !dataKey) return

    try {
      await removeFeed(user, dataKey, feed.key)
      const signedUrl = await user.SEA.sign(feed.key, user.is)
      const res = await fetch(`${window.location.origin}/remove-subscriber`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json;charset=utf-8",
        },
        body: JSON.stringify({code: code, url: signedUrl}),
      })
      if (!res.ok) {
        console.error(res)
      }
    } catch (error) {
      console.error(error)
    }
  }

  const updateGroupFeeds = async (group, remove) => {
    if (!currentGroup || !dataKey) return

    const feeds = group.feeds || []
    const message = "Removing the last feed will remove the group. Continue?"
    if (feeds.length === 1 && !window.confirm(message)) return

    // The name is encrypted together with the feeds, so it's written too.
    const update = await groupData(
      {
        name: group.name,
        feeds: feeds.filter(f => f && f !== remove),
        count: 0,
        latest: 0,
        text: "",
        author: "",
      },
      dataKey,
    )
    user
      .get("public")
      .next("groups")
      .next(currentGroup)
      .put(update, err => {
        if (err) console.error(err)
      })
  }

  const showDelete = feed => {
    // showDelete has two actions, if currentGroup is set then removing a feed
    // from that group, otherwise removing the feed for the user.
    if (currentGroup) {
      const group = groups.all.find(g => g.key === currentGroup)
      if (group && (group.feeds || []).includes(feed.key)) {
        return (
          <IconButton
            edge="end"
            aria-label="delete"
            onClick={() => updateGroupFeeds(group, feed.key)}
          >
            <DeleteIcon />
          </IconButton>
        )
      }

      // Don't show a delete button if the feed is not in the current group.
      return
    }

    const count = groups.all.filter(g =>
      (g.feeds || []).includes(feed.key),
    ).length
    if (!feed.defaultGroup && count === 0) {
      return (
        <IconButton
          edge="end"
          aria-label="delete"
          onClick={() => deleteFeed(feed)}
        >
          <DeleteIcon />
        </IconButton>
      )
    }
  }

  return (
    <ListItem
      disablePadding
      alignItems="flex-start"
      secondaryAction={showDelete(feed)}
    >
      <ListItemButton onClick={() => selectFeed(feed)} selected={selected}>
        <ListItemAvatar>
          {feed.image ? (
            <Avatar alt={`Avatar for ${feed.title}`} src={feed.image} />
          ) : feed.html_url ? (
            <Avatar {...urlAvatar(feed.html_url)} />
          ) : (
            <Avatar>
              <PersonIcon />
            </Avatar>
          )}
        </ListItemAvatar>
        <ListItemText
          primary={
            feed.title &&
            parse(feed.title, {replace: buildHighlighter(highlight)})
          }
          secondary={
            <Link
              href={feed.html_url !== "" ? feed.html_url : feed.key}
              target="_blank"
              rel="noreferrer"
              onClick={e => e.stopPropagation()}
            >
              {highlightText(
                feed.html_url !== "" ? feed.html_url : feed.key,
                highlight,
              )}
            </Link>
          }
        />
        {selected && (
          <IconButton edge="end" aria-label="check">
            <CheckIcon />
          </IconButton>
        )}
      </ListItemButton>
    </ListItem>
  )
}

export default Feed
