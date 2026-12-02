import {useState} from "react"
import parse, {attributesToProps} from "html-react-parser"
import {red} from "@mui/material/colors"
import Avatar from "@mui/material/Avatar"
import Box from "@mui/material/Box"
import Divider from "@mui/material/Divider"
import Grid from "@mui/material/Grid"
import IconButton from "@mui/material/IconButton"
import Link from "@mui/material/Link"
import Typography from "@mui/material/Typography"
import BookmarkIcon from "@mui/icons-material/Bookmark"
import BookmarkBorderIcon from "@mui/icons-material/BookmarkBorder"
import DeleteIcon from "@mui/icons-material/Delete"
import PersonIcon from "@mui/icons-material/Person"
import {ZoomableImage} from "./ImageViewer.jsx"
import MediaImage from "./MediaImage.jsx"
import MediaPlayer from "./MediaPlayer.jsx"
import {urlAvatar} from "../utils/avatar.js"
import {formatDate, decodeEntities} from "../utils/format.js"
import {buildHighlighter, highlightText} from "../utils/highlight.jsx"
import {
  copyMedia,
  groupData,
  itemMediaIds,
  removeMediaCopy,
  saveBookmark,
  removeBookmark as deleteBookmark,
} from "../utils/userData.js"

const contentSx = theme => ({
  overflowWrap: "break-word",
  "& img, & video, & iframe": {maxWidth: "100%", height: "auto"},
  "& pre": {
    overflowX: "auto",
    backgroundColor: theme.palette.action.hover,
    borderRadius: 1,
    padding: theme.spacing(1),
    fontSize: "0.875em",
    fontFamily: "monospace",
  },
  "& code": {
    backgroundColor: theme.palette.action.hover,
    borderRadius: "3px",
    padding: "0.15em 0.3em",
    fontSize: "0.875em",
    fontFamily: "source-code-pro, Menlo, Monaco, Consolas, monospace",
  },
  "& pre code": {
    backgroundColor: "transparent",
    padding: 0,
    borderRadius: 0,
    fontSize: "inherit",
  },
})

const Item = ({
  item,
  itemRefs,
  newFrom,
  isBookmarked,
  isBookmarkGroup,
  bookmarkGroup,
  bookmarkItems,
  user,
  host,
  dataKey,
  searchQuery,
  filter,
}) => {
  const [showMore, setShowMore] = useState(false)
  const stripped =
    item.content && decodeEntities(item.content.replace(/(<([^>]+)>)/g, ""))
  // Shown in the operating system's media controls.
  const playerInfo = {
    title:
      decodeEntities((item.title ?? "").replace(/(<([^>]+)>)/g, "")) ||
      item.feedTitle,
    artist: item.feedTitle,
    artwork: item.feedImage,
  }

  // Highlights the search, or the app bar's text as it's typed.
  const query = searchQuery || filter
  const highlight = buildHighlighter(query)
  // Bookmarks use their own copies of the host's media when the host doesn't
  // have it.
  const mediaKey = isBookmarkGroup ? dataKey : undefined
  const parseOptions = {
    replace: node => {
      if (node.name === "img" && node.attribs["data-media-id"]) {
        return (
          <MediaImage
            user={user}
            host={host}
            id={node.attribs["data-media-id"]}
            alt={node.attribs.alt}
            width={node.attribs.width}
            height={node.attribs.height}
            dataKey={mediaKey}
          />
        )
      }
      // Images the host doesn't store, from old items.
      if (node.name === "img" && node.attribs.src) {
        return <ZoomableImage {...attributesToProps(node.attribs)} />
      }
      if (node.name === "audio" || node.name === "video") {
        // The media is on the element or its first source.
        const source = node.children.find(
          child => child.name === "source" && child.attribs["data-media-id"],
        )
        const id =
          node.attribs["data-media-id"] ?? source?.attribs["data-media-id"]
        if (!id) return

        return (
          <MediaPlayer
            user={user}
            host={host}
            id={id}
            kind={node.name}
            posterId={node.attribs["data-poster-id"]}
            dataKey={dataKey}
            bookmark={isBookmarkGroup}
            info={playerInfo}
            itemKey={item.key}
          />
        )
      }
      return highlight?.(node)
    },
  }

  const addBookmark = async () => {
    if (isBookmarked || !dataKey) return

    const tag = /(<([^>]+)>)/g
    const text = decodeEntities(
      item.title
        ? item.title.replace(tag, "")
        : item.content
          ? item.content.replace(tag, "")
          : "",
    )
    const now = Date.now()
    const data = {
      key: item.guid,
      title: item.title,
      content: item.content,
      author: item.author,
      category: item.category || null,
      enclosure: item.enclosure || null,
      permalink: item.permalink,
      guid: item.guid,
      timestamp: item.timestamp,
      bookmarkedAt: now,
      feedUrl: item.feedUrl,
      feedTitle: item.feedTitle,
      feedImage: item.feedImage,
      url: item.url,
    }
    await saveBookmark(user, dataKey, data).catch(console.error)
    const groupStats = {
      bookmarks: true,
      latest: now,
      timestamp: now,
      text: text.length > 200 ? text.substring(0, 200) : text,
      author: item.author || "",
    }
    if (bookmarkGroup) {
      const update = await groupData(groupStats, dataKey)
      await user
        .get("public")
        .next("groups")
        .next(bookmarkGroup.key)
        .put(update)
        .catch(console.error)
    } else {
      const group = await groupData({name: "Bookmarks", ...groupStats}, dataKey)
      await user
        .get("public")
        .next("groups")
        .put(group, true)
        .catch(console.error)
    }

    // Media the host hasn't stored yet is copied when the bookmark is shown.
    for (const id of Object.values(itemMediaIds(data)).flat()) {
      await copyMedia(user, host, dataKey, id).catch(console.error)
    }
  }

  const removeBookmark = async () => {
    if (!dataKey) return

    await deleteBookmark(user, dataKey, item.guid).catch(console.error)
    // Copies are kept while other bookmarks use the same media.
    const used = new Set()
    for (const other of Object.values(bookmarkItems ?? {})) {
      if (other?.guid === item.guid) continue

      for (const id of Object.values(itemMediaIds(other)).flat()) used.add(id)
    }
    for (const id of Object.values(itemMediaIds(item)).flat()) {
      if (used.has(id)) continue

      await removeMediaCopy(user, dataKey, id).catch(console.error)
    }
  }

  return (
    <Grid
      item
      xs={12}
      data-item-key={item.key}
      ref={node => {
        if (node) {
          itemRefs.current.set(item.key, node)
        } else {
          itemRefs.current.delete(item.key)
        }
      }}
    >
      <Box sx={{pt: 2}}>
        <Box sx={{display: "flex"}}>
          {item.feedImage ? (
            <Avatar alt={`Avatar for ${item.feedTitle}`} src={item.feedImage} />
          ) : item.feedUrl ? (
            <Avatar {...urlAvatar(item.feedUrl)} />
          ) : (
            <Avatar>
              <PersonIcon />
            </Avatar>
          )}
          <Typography
            variant="h6"
            sx={{
              ml: 1,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {item.author
              ? highlightText(item.author.replace(/^https?:\/\//, ""), query)
              : highlightText(item.feedTitle, query)}
          </Typography>
          {isBookmarkGroup ? (
            <IconButton
              size="small"
              onClick={removeBookmark}
              sx={{color: "action.active"}}
            >
              <DeleteIcon fontSize="small" />
            </IconButton>
          ) : (
            <IconButton
              size="small"
              onClick={addBookmark}
              sx={{color: isBookmarked ? "primary.main" : "action.active"}}
            >
              {isBookmarked ? (
                <BookmarkIcon fontSize="small" />
              ) : (
                <BookmarkBorderIcon fontSize="small" />
              )}
            </IconButton>
          )}
          <Box sx={{flexGrow: 1}} />
          <Link
            href={item.permalink}
            target="_blank"
            variant="body2"
            sx={{mt: 1, whiteSpace: "nowrap"}}
          >
            {formatDate(item.timestamp)}
          </Link>
        </Box>
        {item.title && (
          <Typography>
            <b>{parse(item.title, parseOptions)}</b>
          </Typography>
        )}
        {item.content && stripped.length > 1200 && showMore && (
          <Typography component="div" sx={contentSx}>
            {parse(item.content, parseOptions)}{" "}
            <Link
              component="button"
              onClick={() => {
                setShowMore(false)
              }}
            >
              show less
            </Link>
          </Typography>
        )}
        {item.content && stripped.length > 1200 && !showMore && (
          <Typography>
            {highlightText(stripped.substring(0, 800), query)}...{" "}
            <Link
              component="button"
              onClick={() => {
                setShowMore(true)
              }}
            >
              show more
            </Link>
          </Typography>
        )}
        {item.content && stripped.length <= 1200 && (
          <Typography component="div" sx={contentSx}>
            {parse(item.content, parseOptions)}
          </Typography>
        )}
        {item.enclosure &&
          item.enclosure.photo &&
          item.enclosure.photo.map(p =>
            // Bookmarks saved before media was stored still have links.
            p.id ? (
              <MediaImage
                key={p.id}
                user={user}
                host={host}
                id={p.id}
                alt={p.alt}
                dataKey={mediaKey}
              />
            ) : (
              <ZoomableImage key={p.link} src={p.link} alt={p.alt} />
            ),
          )}
        {["audio", "video"].map(kind =>
          (item.enclosure?.[kind] ?? []).map(source =>
            // Bookmarks saved before media was stored still have links.
            !source.includes("://") ? (
              <MediaPlayer
                key={source}
                user={user}
                host={host}
                id={source}
                kind={kind}
                dataKey={dataKey}
                bookmark={isBookmarkGroup}
                info={playerInfo}
                itemKey={item.key}
              />
            ) : source.startsWith("https") && kind === "audio" ? (
              <audio
                key={source}
                controls
                crossOrigin="anonymous"
                src={source}
                style={{width: "100%"}}
              ></audio>
            ) : source.startsWith("https") ? (
              <video
                key={source}
                controls
                src={source}
                style={{maxWidth: "100%"}}
              ></video>
            ) : (
              <Link key={source} href={source} target="_blank">
                {source}
              </Link>
            ),
          ),
        )}
      </Box>
      {item.key === newFrom && (
        <Divider
          textAlign="right"
          sx={theme => ({
            borderColor: red[900],
            color: red[900],
            ...theme.applyStyles("dark", {
              borderColor: red[500],
              color: red[500],
            }),
          })}
        >
          New
        </Divider>
      )}
    </Grid>
  )
}

export default Item
