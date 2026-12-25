/** The demo library: what the API answers to the app's reads, from the web screens' fixtures. */
import { contentText } from "@library/reader";
import type {
  CardList,
  ChatHistory,
  ConnectorList,
  Item,
  Page,
  PageList,
  SyncPage,
} from "@library/schema";
import * as F from "../../web/screens/fixtures";

const on = (shelf: Item["shelf"]) => F.ITEMS.filter((item) => item.shelf === shelf);
const reading = on("reading").filter((item) => item.status === "ready");

/** Each highlight where its words are: the fixtures' places are of an older text. */
const text = contentText(F.ARTICLE);
const highlights = F.HIGHLIGHTS.map((highlight) => {
  const start = text.indexOf(highlight.quote);
  return start < 0
    ? highlight
    : { ...highlight, position: { start, end: start + highlight.quote.length } };
});

/** The texts of the entries that differ: what the feed sent, what opens first, and the page. */
const entryTexts = Object.fromEntries(
  ["en4", "en5", "en6"].flatMap((id) =>
    (["auto", "feed", "page"] as const).map((origin) => [
      `/entries/${id}/content?origin=${origin}`,
      F.entryContent(id, origin),
    ]),
  ),
);

/** Every page of the index: the two that are written out, and the others with the first one's text. */
const pages = Object.fromEntries(
  F.PAGES.map((page) => {
    const written = [F.PAGE, F.TOPIC_PAGE].find(({ id }) => id === page.id);
    return [`/pages/${page.id}`, written ?? ({ ...F.PAGE, ...page, comments: [] } satisfies Page)];
  }),
);

export const DEMO = {
  now: F.NOW,
  answers: {
    "/me": { id: "demo", name: "Ada", admin: false },
    // The whole library in one page.
    "/sync": {
      items: F.ITEMS,
      texts: F.ITEMS.map((item) => ({ itemId: item.id, updatedAt: item.updatedAt })),
      highlights,
      notes: F.NOTES,
      sources: F.SOURCES.map(({ unreadCount: _count, ...source }) => source),
      entries: F.ENTRIES,
      gone: [],
      first: true,
      last: true,
      cursor: "demo",
      more: false,
    } satisfies SyncPage,
    "/up-next": {
      entries: reading.slice(0, 3).map((item, n) => ({
        rank: n + 1,
        reason: [
          "You highlighted two pieces on this last week",
          "Short, and it answers a question you wrote down",
          "Follows what you finished on Sunday",
        ][n],
        item,
      })),
    },
    "/search": { results: F.SEARCH, meaning: true },
    "/items/*/content": {
      itemId: "demo",
      blocks: F.ARTICLE,
      extractor: { name: "demo", version: "1" },
      quality: 1,
    },
    "/items/*/enrichment": F.ENRICHMENT,
    "/entries/*/content": F.entryContent("en1", "feed"),
    ...entryTexts,
    "/connectors": { connectors: F.CONNECTORS } satisfies ConnectorList,
    "/sources/discover": F.DISCOVERY,
    "/bulletin": { cards: [...F.CARDS, F.QUOTED_CARD], next: null } satisfies CardList,
    "/bulletin?history=true": { cards: F.PAST_CARDS, next: null } satisfies CardList,
    "/chat": { messages: F.CHAT, keepDays: 7 } satisfies ChatHistory,
    "/encyclopedia": F.ENCYCLOPEDIA,
    "/pages": { pages: F.PAGES, next: null } satisfies PageList,
    ...pages,
  },
};
