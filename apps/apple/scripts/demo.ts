/** The demo library: what the API answers to the app's reads, from the web screens' fixtures. */
import { crc32, deflateSync } from "node:zlib";
import { contentText } from "@library/reader";
import type {
  ActivityList,
  Block,
  CardList,
  ChatHistory,
  CollectionDetail,
  CollectionList,
  ConnectorList,
  DraftList,
  Highlight,
  Item,
  ItemCollections,
  ItemContent,
  ItemList,
  ItemMedia,
  ItemReportState,
  ItemsOfTopic,
  LibrarianRunList,
  Link,
  LinkList,
  MyInvites,
  OwnerMemoryList,
  Page,
  PageList,
  PdfLayout,
  PitchList,
  PushDeviceList,
  PushKey,
  SyncPage,
  TopicList,
} from "@library/schema";
import { helveticaWidth, makePdf } from "../../../packages/extractor/test/make-pdf";
import * as F from "../../web/screens/fixtures";

const TOPICS = F.ENRICHMENT.topics;

/** A picture of the demo's book, kept with the item as the API keeps one. */
const PLATE = "/items/e1/assets/plate.png";
const BOOK: Block[] = [
  {
    type: "paragraph",
    content: [
      {
        text: "Each pattern describes a problem that comes back again and again, and then the heart of its solution, so that you can use it a million times without doing it the same way twice.",
      },
      { text: " " },
      { text: "Read the last words first.", to: "last" },
    ],
  },
  {
    type: "image",
    src: PLATE,
    alt: "Three paths that meet at a round square",
    caption: [{ text: "Paths and goals: people walk to what they can see." }],
  },
  ...F.ARTICLE.slice(0, 2),
  {
    type: "paragraph",
    content: [{ text: "A pattern is finished when nobody asks what it is for.", id: "last" }],
  },
];

/** A plate in three flat colours, as a PNG: lines and a round square. */
function makePicture(width = 1200, height = 900): Buffer {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [dx, dy] = [x - 600, y - 450];
      const isSquare = Math.hypot(dx, dy) < 170;
      const isPath = Math.abs(dy) < 26 || (dy < 0 && Math.abs(dx) < 26) || Math.abs(dx - dy) < 36;
      const colour = isSquare ? [255, 72, 176] : isPath ? [29, 29, 31] : [242, 242, 244];
      rows.set(colour, y * (width * 3 + 1) + 1 + x * 3);
    }
  }
  const part = (name: string, data: Buffer) => {
    const named = Buffer.concat([Buffer.from(name), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(named));
    return Buffer.concat([size, named, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  // Eight bits a colour, and three colours.
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    part("IHDR", head),
    part("IDAT", deflateSync(rows)),
    part("IEND", Buffer.alloc(0)),
  ]);
}

/** A recording, which the web's fixtures have only within a text. `DemoTransport` makes its file. */
const RECORDING: Item = {
  ...(F.ITEMS[0] as Item),
  id: "rec1",
  type: "audio",
  title: "An afternoon in the print shop",
  author: "Ines Prado",
  site: "print.example.org",
  url: "https://print.example.org/shop-talk",
  shelf: "stacks",
  readingFraction: 0.35,
  mediaPosition: 210,
};
const ITEMS = [
  // A video YouTube has: the player asks it even in the demo library.
  ...F.ITEMS.map((item) =>
    item.id === "v1" ? { ...item, url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ" } : item,
  ),
  RECORDING,
  // Links as they stand while they are read, and one a fault of ours stopped.
  ...["mira_writes", "tessel_lab"].map((name, n) => ({
    ...(F.ITEMS[0] as Item),
    id: `x${n + 1}`,
    type: "tweet" as const,
    title: null,
    author: null,
    site: "x.com",
    url: `https://x.com/${name}/status/211786666897429300${n}?s=12`,
    status: n ? ("failed" as const) : ("extracting" as const),
    error: n ? "Something went wrong on our side. It is tried again by itself." : null,
    readingFraction: 0,
    createdAt: F.NOW - (26 + n) * 3_600_000,
  })),
];
if (new Set(ITEMS.map((item) => item.id)).size < ITEMS.length) {
  throw new Error("Two items of the demo library have one id.");
}

const said = (start: number, text: string): Block => ({
  type: "paragraph",
  content: [{ text }],
  time: { start, end: start + 20 },
});
const TRANSCRIPT: Block[] = [
  said(0, "We print on Thursdays, because the ink wants a day to dry before anybody folds it."),
  said(
    95,
    "The drum is the part people ask about. It holds one colour, and it is heavier than it looks.",
  ),
  said(210, "When the second colour lands a little beside the first, that is not a mistake to me."),
  said(340, "Somebody always asks whether a screen could do the same, and I hand them a sheet."),
];

/** A paper of two pages, drawn as a PDF, with its text and where each line of it is. */
const LINES: { page: number; x: number; y: number; size: number; words: string }[] = [
  { page: 0, x: 72, y: 110, size: 24, words: "Attention is all you need" },
  { page: 0, x: 72, y: 142, size: 12, words: "A demo page in place of the paper" },
  ...[
    "A page of a PDF is drawn the way it was printed,",
    "with its columns, its tables and its figures.",
    "The words lie over the picture, so they can be",
    "selected, highlighted and searched like any text.",
    "A figure without words is captured as a region.",
  ].map((words, n) => ({ page: 0, x: 72, y: 190 + n * 24, size: 16, words })),
  { page: 1, x: 72, y: 110, size: 18, words: "The second page" },
  { page: 1, x: 72, y: 150, size: 16, words: "The reader opens on the page where it was left." },
];
const PAPER: Block[] = LINES.map(({ words }) => ({
  type: "paragraph",
  content: [{ text: words }],
}));
const PAGE = { width: 612, height: 792 };
const paperText = contentText(PAPER);
const pdf = makePdf(
  [0, 1].map((page) => ({
    ...PAGE,
    texts: LINES.filter((line) => line.page === page).map(({ words, x, y, size }) => ({
      text: words,
      x,
      y,
      size,
    })),
  })),
);
const layout: PdfLayout = {
  pages: [0, 1].map((page) => ({
    ...PAGE,
    spans: LINES.filter((line) => line.page === page).map(({ words, x, y, size }) => ({
      o: paperText.indexOf(words),
      l: words.length,
      x: x / PAGE.width,
      y: (y - size * 0.8) / PAGE.height,
      w: helveticaWidth(words, size) / PAGE.width,
      h: (size * 1.1) / PAGE.height,
    })),
  })),
};
const content = (itemId: string, blocks: Block[]): ItemContent => ({
  itemId,
  blocks,
  extractor: { name: "demo", version: "1" },
  quality: 1,
});
const media = (itemId: string, player: ItemMedia["player"]): ItemMedia => ({
  itemId,
  player,
  transcript: { status: "done", source: "captions", partial: false, error: null },
  visual: { status: "none", scenes: [], partial: false, error: null },
  body: [],
});

const on = (shelf: Item["shelf"]) => ITEMS.filter((item) => item.shelf === shelf);
const reading = on("reading").filter((item) => item.status === "ready");

const paperQuote = "selected, highlighted and searched like any text.";
const PAPER_HIGHLIGHT: Highlight = {
  ...(F.HIGHLIGHTS[0] as Highlight),
  id: "hp1",
  itemId: "p1",
  quote: paperQuote,
  position: {
    start: paperText.indexOf(paperQuote),
    end: paperText.indexOf(paperQuote) + paperQuote.length,
  },
  rects: null,
};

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

/** What is in each Collection: from its own place in the list on, so that no item is in all of them. */
const inCollection = F.COLLECTIONS.map(({ itemCount }, n) => ITEMS.slice(n, n + itemCount));
const collections = Object.fromEntries(
  F.COLLECTIONS.map(({ itemCount: _count, ...collection }, n) => [
    `/collections/${collection.id}`,
    { collection, items: inCollection[n] ?? [] } satisfies CollectionDetail,
  ]),
);

/** A page of the Encyclopedia that rests on the article, beside the post it is connected to. */
const PAGE_LINK: Link = {
  ...(F.LINKS[0] as Link),
  id: "l2",
  source: { type: "item", id: "a1", itemId: "a1", title: null, quote: "" },
  target: { type: "page", id: F.PAGE.id, itemId: null, title: F.PAGE.title, quote: "" },
  relation: { key: "supports", name: "supports" },
  explanation: "The page takes its main claim from this article.",
  evidence: { source: "", target: "" },
};

export const DEMO = {
  now: F.NOW,
  /** What is no JSON, in Base64. */
  files: {
    "/items/p1/file": Buffer.from(pdf).toString("base64"),
    [PLATE]: makePicture().toString("base64"),
  },
  answers: {
    "/me": { id: "demo", name: "Ada", admin: false },
    // The whole library in one page.
    "/sync": {
      items: ITEMS,
      texts: ITEMS.map((item) => ({ itemId: item.id, updatedAt: item.updatedAt })),
      highlights: [...highlights, PAPER_HIGHLIGHT],
      notes: F.NOTES,
      collections: F.COLLECTIONS.map(({ itemCount: _count, ...collection }) => collection),
      // The order of a Collection's page: what was put in last is first.
      collectionItems: F.COLLECTIONS.flatMap(({ id, createdAt }, place) =>
        (inCollection[place] ?? []).map((item, n) => ({
          id: `${id}-${item.id}`,
          collectionId: id,
          itemId: item.id,
          createdAt: createdAt - n * 1000,
        })),
      ),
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
    "/items/*/content": content("demo", F.ARTICLE),
    "/items/p1/content": content("p1", PAPER),
    "/items/e1/content": content("e1", BOOK),
    "/items/p1/layout": layout,
    "/items/rec1/content": content("rec1", TRANSCRIPT),
    "/items/v1/media": media("v1", { kind: "youtube", videoId: "aqz-KE-bpKQ" }),
    "/items/rec1/media": media("rec1", { kind: "audio", src: "demo:recording" }),
    "/items/*/enrichment": F.ENRICHMENT,
    "/items/*/links": { links: [] } satisfies LinkList,
    "/items/a1/links": { links: [...F.LINKS, PAGE_LINK] } satisfies LinkList,
    "/items/*/report": { report: null, answered: null } satisfies ItemReportState,
    "/entries/*/content": F.entryContent("en1", "feed"),
    ...entryTexts,
    "/connectors": { connectors: F.CONNECTORS } satisfies ConnectorList,
    "/sources/discover": F.DISCOVERY,
    "/sources/make": F.MADE,
    "/bulletin": { cards: [...F.CARDS, F.QUOTED_CARD], next: null } satisfies CardList,
    "/bulletin?history=true": { cards: F.PAST_CARDS, next: null } satisfies CardList,
    "/activity": { activities: F.ACTIVITY, next: null } satisfies ActivityList,
    "/chat": { messages: F.CHAT, keepDays: 7 } satisfies ChatHistory,
    "/encyclopedia": F.ENCYCLOPEDIA,
    "/pages": { pages: F.PAGES, next: null } satisfies PageList,
    ...pages,
    "/topics": {
      topics: TOPICS.map((topic, n) => ({ ...topic, items: 4 - n })),
    } satisfies TopicList,
    ...Object.fromEntries(
      TOPICS.map((topic, n) => [
        `/topics/${topic.id}`,
        { topic, items: reading.slice(n, n + 4) } satisfies ItemsOfTopic,
      ]),
    ),
    "/collections": { collections: F.COLLECTIONS, suggested: ["c2"] } satisfies CollectionList,
    ...collections,
    "/items/*/collections": { collectionIds: ["c1"] } satisfies ItemCollections,
    "/items?limit=200&view=deleted": { items: F.DELETED, next: null } satisfies ItemList,
    "/pitches": { pitches: F.PITCHES } satisfies PitchList,
    "/drafts": { drafts: F.DRAFTS } satisfies DraftList,
    "/invites": F.MY_INVITES satisfies MyInvites,
    "/librarian/runs": F.LIBRARIAN_RUNS satisfies LibrarianRunList,
    "/membership": F.MEMBERSHIP,
    "/push/key": { publicKey: null, apps: true } satisfies PushKey,
    "/push/devices": { devices: [] } satisfies PushDeviceList,
    "/membership/card": { ...F.MEMBERSHIP_CARD, name: "Ada" },
    "/memories": { memories: F.OWNER_MEMORIES } satisfies OwnerMemoryList,
  },
};
