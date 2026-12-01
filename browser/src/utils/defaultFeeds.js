import {bbcFavicon, tcFavicon, cbsFavicon} from "../images/favicons.js"

export const defaultFeeds = [
  {
    key: "https://feeds.bbci.co.uk/news/world/rss.xml",
    title: "BBC News",
    html_url: "https://www.bbc.co.uk/news/world",
    language: "en-gb",
    image: bbcFavicon,
    defaultGroup: "News",
  },
  {
    key: "https://techcrunch.com/feed",
    title: "TechCrunch",
    html_url: "https://techcrunch.com",
    language: "en-US",
    image: tcFavicon,
    defaultGroup: "Tech",
  },
  {
    key: "https://www.cbssports.com/rss/headlines",
    title: "CBSSports.com Headlines",
    html_url: "https://www.cbssports.com",
    language: "en-us",
    image: cbsFavicon,
    defaultGroup: "Sport",
  },
]

export const defaultGroups = ["News", "Tech", "Sport"]
