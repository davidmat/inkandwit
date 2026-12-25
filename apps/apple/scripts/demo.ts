/** The demo library: what the API answers to the app's reads, from the web screens' fixtures. */
import { contentText } from "@library/reader";
import type { Item, SyncPage } from "@library/schema";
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
  },
};
