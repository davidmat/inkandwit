/**
 * The library the App Store's pictures show. Every work, site and person in it is made up and every
 * word of it is written here: Apple asks for the rights to all that a picture shows (2.3.9), and the
 * web screens' fixtures name real people and publications.
 */
import { contentText } from "@library/reader";
import type {
  Block,
  Card,
  CardList,
  ChatHistory,
  CollectionList,
  EncyclopediaIndex,
  Entry,
  EntryContent,
  Highlight,
  Item,
  ItemContent,
  ItemEnrichment,
  Note,
  Page,
  PageList,
  PageSummary,
  Source,
  SyncPage,
} from "@library/schema";
import * as F from "../../web/screens/fixtures";

const NOW = F.NOW;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const item = (over: Partial<Item> & Pick<Item, "id" | "title" | "author" | "site">): Item => ({
  ...(F.ITEMS[0] as Item),
  type: "article",
  url: `https://${over.site}/${over.id}`,
  progress: "unread",
  readingFraction: 0,
  createdAt: NOW - DAY,
  touchedAt: NOW - DAY,
  updatedAt: NOW - DAY,
  ...over,
});

const ITEMS: Item[] = [
  item({
    id: "a1",
    title: "What a street tree is for",
    author: "Maren Tolvik",
    site: "leafandkerb.example",
    progress: "in_progress",
    readingFraction: 0.42,
    createdAt: NOW - 3 * HOUR,
    touchedAt: NOW - HOUR,
  }),
  item({
    id: "a2",
    title: "The case for a slower inbox",
    author: "Idris Vanterpoole",
    site: "quietdesk.example",
    createdAt: NOW - 5 * HOUR,
  }),
  item({
    id: "v1",
    type: "video",
    title: "Folding a book from one sheet",
    author: "Paper & Thread",
    site: "paperandthread.example",
    createdAt: NOW - 8 * HOUR,
  }),
  item({
    id: "p1",
    type: "pdf",
    title: "Shade, heat and the width of a pavement",
    author: "Osei Lindqvist",
    site: "cityclimate.example",
    createdAt: NOW - DAY,
  }),
  item({
    id: "rec1",
    type: "audio",
    title: "A night with the harbour pilots",
    author: "Low Tide Radio",
    site: "lowtide.example",
    createdAt: NOW - 2 * DAY,
  }),
  item({
    id: "a3",
    title: "How a small town kept its cinema",
    author: "Petra Olafsen",
    site: "marketsquare.example",
    createdAt: NOW - 3 * DAY,
  }),
  item({
    id: "a4",
    title: "Notes on baking with old flour",
    author: "Tomasz Bellweather",
    site: "crumbandcrust.example",
    createdAt: NOW - 4 * DAY,
  }),
  item({
    id: "s1",
    title: "A field guide to rain gardens",
    author: "Maren Tolvik",
    site: "leafandkerb.example",
    shelf: "reference",
    createdAt: NOW - 9 * DAY,
  }),
];

const p = (text: string): Block => ({ type: "paragraph", content: [{ text }] });
const h = (text: string): Block => ({ type: "heading", level: 2, content: [{ text }] });
const QUOTE = "A tree is the only thing on the street that is worth more every year.";
const SHADE = "One old plane tree cools a bus stop better than any roof we could build over it";
const ARTICLE: Block[] = [
  p(
    "Ask a city what a street tree costs and you get an answer to the cent. Ask what it is for and the room goes quiet.",
  ),
  p(
    `The lamp beside it wears out. The paving cracks, the bench is painted again. ${QUOTE} It asks for water in its first summers and for patience after that.`,
  ),
  h("Shade is a public service"),
  p(
    `On the hottest afternoon of August I walked the same route twice, once along the trees and once across the square. ${SHADE}, and nobody had to order it from a catalogue.`,
  ),
  p(
    "People had noticed long before I did. They crossed the road for it. They stood in a line that bent with the shadow, and moved along with it as the afternoon went on.",
  ),
  h("Plant for the person after you"),
  p(
    "Whoever plants a lime tree today will not sit under it at its best. That is not a reason to plant something faster. It is a reason to write down why you chose it, so that the next person leaves it standing.",
  ),
  p(
    "The best street I know was planted by somebody whose name is on no sign. There is only a line in an old ledger: forty limes, two metres from the kerb, room for the roots.",
  ),
];
const words = contentText(ARTICLE);
const highlight = (id: string, quote: string, hoursAgo: number): Highlight => {
  const start = words.indexOf(quote);
  if (start < 0) throw new Error(`The article does not say "${quote}".`);
  return {
    ...(F.HIGHLIGHTS[0] as Highlight),
    id,
    itemId: "a1",
    quote,
    prefix: words.slice(Math.max(0, start - 30), start),
    suffix: words.slice(start + quote.length, start + quote.length + 30),
    position: { start, end: start + quote.length },
    createdAt: NOW - hoursAgo * HOUR,
    updatedAt: NOW - hoursAgo * HOUR,
  };
};
const HIGHLIGHTS = [highlight("h1", QUOTE, 2), highlight("h2", SHADE, 1)];
const NOTES: Note[] = [
  {
    ...(F.NOTES[0] as Note),
    id: "n1",
    itemId: "a1",
    targetType: "highlight",
    targetId: "h2",
    body: "Use this for the piece about our own street.",
  },
];

const source = (
  id: string,
  title: string,
  site: string,
  folder: string,
  unread: number,
): Source => ({
  ...(F.SOURCES[0] as Source),
  id,
  title,
  feedTitle: title,
  folder,
  address: `https://${site}/feed.xml`,
  siteUrl: `https://${site}`,
  iconUrl: null,
  unreadCount: unread,
});
const SOURCES = [
  source("src1", "Leaf & Kerb", "leafandkerb.example", "City", 2),
  source("src2", "The Market Square", "marketsquare.example", "City", 1),
  source("src3", "Crumb & Crust", "crumbandcrust.example", "Kitchen", 2),
  source("src4", "Low Tide Radio", "lowtide.example", "Listening", 1),
];
const entry = (
  id: string,
  from: Source,
  hoursAgo: number,
  title: string,
  author: string,
  summary: string,
): Entry => ({
  ...(F.ENTRIES[0] as Entry),
  id,
  sourceId: from.id,
  sourceTitle: from.title,
  title,
  author,
  summary,
  url: `${from.siteUrl}/${id}`,
  publishedAt: NOW - hoursAgo * HOUR,
  createdAt: NOW - hoursAgo * HOUR,
  updatedAt: NOW - hoursAgo * HOUR,
});
const [leaf, square, crumb, tide] = SOURCES as [Source, Source, Source, Source];
const ENTRIES = [
  entry(
    "en1",
    leaf,
    2,
    "Forty limes and an old ledger",
    "Maren Tolvik",
    "Who planted the best street in town, and what they wrote down for us.",
  ),
  entry(
    "en2",
    crumb,
    4,
    "The loaf that waits for you",
    "Tomasz Bellweather",
    "A dough that rises while you sleep and forgives you for sleeping in.",
  ),
  entry(
    "en3",
    square,
    7,
    "Saturday’s market moves indoors",
    "Petra Olafsen",
    "The old tram shed gets its doors back, and thirty stalls with them.",
  ),
  entry(
    "en4",
    tide,
    11,
    "Episode 48: The lighthouse that stayed lit",
    "Low Tide Radio",
    "Three keepers, one lamp and a winter without a ferry.",
  ),
  entry(
    "en5",
    leaf,
    26,
    "Rain gardens, one year on",
    "Maren Tolvik",
    "Which plants came through a wet spring and a dry July.",
  ),
  entry(
    "en6",
    crumb,
    30,
    "What to do with too many plums",
    "Tomasz Bellweather",
    "Jam, a cake, and a jar to give to the neighbours.",
  ),
];

const page = (id: string, kind: string, title: string, summary: string): PageSummary => ({
  ...(F.PAGES[0] as PageSummary),
  id,
  kind,
  title,
  summary,
  topicId: kind === "topic" ? `t-${id}` : null,
  itemId: null,
  unreadOnly: false,
});
const PAGES = [
  page(
    "pg1",
    "concept",
    "Street trees",
    "What trees do for a street, and why your reading keeps coming back to shade.",
  ),
  page("pg2", "topic", "Living cities", "Streets, shade and water: 14 items, 6 pages."),
  page("pg3", "concept", "Rain gardens", "Planted hollows that hold a street’s rain."),
  page("pg4", "topic", "Slow work", "Doing fewer things, and finishing them."),
  page("pg5", "person", "Maren Tolvik", "Writes about trees, kerbs and the people between them."),
  page("pg6", "answer", "Which trees suit a narrow street?", "Three of your sources agree."),
];
const [trees, cities, rain, slow, maren, answer] = PAGES as [
  PageSummary,
  PageSummary,
  PageSummary,
  PageSummary,
  PageSummary,
  PageSummary,
];
const recent = (of: PageSummary, hoursAgo: number, changes: number) => ({
  page: of,
  cause: "compile" as const,
  causes: ["compile" as const],
  changes,
  createdAt: NOW - hoursAgo * HOUR,
});
const ENCYCLOPEDIA: EncyclopediaIndex = {
  kinds: [
    { key: "topic", name: "Topic", pages: 8 },
    { key: "concept", name: "Concept", pages: 23 },
    { key: "person", name: "Person", pages: 4 },
    { key: "answer", name: "Answer", pages: 2 },
  ],
  topics: [
    { page: cities, items: 14, pages: [trees, rain] },
    { page: slow, items: 6, pages: [maren] },
  ],
  recent: [recent(trees, 5, 2), recent(rain, 9, 1), recent(answer, 30, 1)],
  total: 37,
};
const cited = (
  type: "item" | "highlight" | "note",
  id: string,
  of: string,
  quote: string | null,
) => ({
  type,
  id,
  itemId: of,
  title: ITEMS.find((found) => found.id === of)?.title ?? "",
  quote,
  shelf: "reading" as const,
  asOf: { day: "2026-12-02", basis: "published" as const },
  capture: null,
});
const PAGE: Page = {
  ...F.PAGE,
  ...trees,
  doubts: null,
  body: [
    "## What they do",
    "A street tree gives shade, holds rain and slows a street down. [item:a1] It is also the one thing there that gains value with age. [highlight:h1]",
    "Measurements from one summer put the difference between a shaded and an open pavement at eleven degrees. [item:p1]",
    "## Room for the roots",
    "Your sources agree that a narrow street is no reason to leave trees out, as long as the roots get their own strip. [item:s1] You marked the bus stop as the example to use for your own street. [note:n1]",
    // From here on only an iPad shows it: an iPhone's picture ends above.
    "## Who looks after them",
    "The first summers decide. A young tree needs water by hand and somebody who notices when it leans. [item:a1] After that it asks for little more than to be left standing, which takes a written reason. [item:a1]",
    "- Choose the place before the tree: sun in the morning, no drain under the roots. [item:s1]\n- Write down why it was chosen, for the person who wants to cut it down. [item:a1]\n- Count shade as a public service, next to lamps and benches. [highlight:h2]",
    "## Where your sources differ",
    "One of them plants in open ground or not at all. The other would rather have a tree in a large pot than no tree, on streets where pipes leave no room below. [item:p1] [item:s1] Both measure success by the hottest afternoon of the year, not by the number of trees planted. [item:p1]",
    "## What is still open",
    "None of your sources says what a street loses in the ten years after an old tree is felled. [item:a1] The measurements you saved begin after planting, and compare one street with another instead of with its own past. [item:p1]",
  ].join("\n\n"),
  citations: [
    cited("item", "a1", "a1", null),
    cited("highlight", "h1", "a1", QUOTE),
    cited("highlight", "h2", "a1", SHADE),
    cited("item", "p1", "p1", null),
    cited("item", "s1", "s1", null),
    cited("note", "n1", "a1", NOTES[0]?.body ?? null),
  ],
  links: [
    {
      id: "pl1",
      relation: { key: "part_of", name: "part of" },
      direction: "out",
      page: { id: "pg2", kind: "topic", title: "Living cities" },
      explanation: "A concept within the Topic.",
    },
  ],
  comments: [],
};

const card = (over: Partial<Card> & Pick<Card, "id" | "kind" | "body">): Card => ({
  ...(F.CARDS[0] as Card),
  state: "seen",
  refs: [],
  actions: [],
  lines: [],
  answer: null,
  ...over,
});
const CARDS: Card[] = [
  card({
    id: "k0",
    kind: "recall",
    state: "new",
    body: "What is the only thing on the street that is worth more every year?",
    refs: [{ type: "item", id: "a1", label: "What a street tree is for" }],
    actions: [
      { key: "remembered", label: "I remembered" },
      { key: "forgot", label: "I forgot" },
    ],
    answer: "A tree: everything around it wears out.",
  }),
  card({
    id: "k1",
    kind: "contradiction",
    body: "Two of your sources disagree about narrow streets. One wants a strip for the roots, the other wants trees in pots.",
    refs: [
      { type: "item", id: "s1", label: "A field guide to rain gardens" },
      { type: "item", id: "p1", label: "Shade, heat and the width of a pavement" },
    ],
    actions: [{ key: "noted", label: "Noted" }],
  }),
  card({
    id: "k4",
    kind: "collection_suggestion",
    body: "Three items you saved this week fit “Our street”.",
    refs: [{ type: "collection", id: "c1", label: "Our street" }],
    actions: [{ key: "add", label: "Add to the Collection" }],
  }),
  // From here on only an iPad shows them: an iPhone's picture ends above.
  card({
    id: "k3",
    kind: "changes",
    body: "Housekeeping today: 3 changes.",
    lines: [
      {
        activityId: "ac1",
        summary: "Revised “Street trees” with 2 new sources",
        undone: false,
      },
      { activityId: "ac2", summary: "Tagged 3 items “trees”", undone: false },
      {
        activityId: "ac3",
        summary: "Moved “Notes on baking with old flour” to the Archive",
        undone: true,
      },
    ],
    actions: [{ key: "keep", label: "Keep all" }],
    createdAt: NOW - 7 * HOUR,
  }),
  card({
    id: "k5",
    kind: "connection",
    body: "The harbour pilots and the clerk with the ledger do the same work: they write down what they see, for whoever comes next.",
    refs: [
      { type: "item", id: "rec1", label: "A night with the harbour pilots" },
      { type: "item", id: "a1", label: "What a street tree is for" },
    ],
    actions: [{ key: "noted", label: "Noted" }],
    createdAt: NOW - DAY,
  }),
];

const ENRICHMENT: ItemEnrichment = {
  itemId: "a1",
  summary:
    "Street trees are the one thing in a street that gains value with age, and shade is their work.",
  keyPoints: ["Shade is a public service", "Write down why a tree was chosen"],
  whyItMatters: "You are collecting examples for a piece about your own street.",
  tags: [{ id: "tg1", name: "trees" }],
  topics: [{ id: "t-pg2", name: "Living cities", description: "Streets, shade and water." }],
};
/** What the first entry of Feeds says, which an iPad shows beside its list. */
const LEDGER: Block[] = [
  p(
    "The best street in town was planted by a clerk. His ledger is still in the cellar of the town hall: forty limes, two carts of leaf mould, one boy with a bucket, and a note that the baker had promised to keep an eye on them.",
  ),
  p(
    "He wrote down every tree by its number for eleven years. Number 7 leaned. Number 19 was hit by a cart and bound with sailcloth. Number 31 was replaced twice, and then the clerk moved it a metre to the left, away from a drain, and it has stood there since.",
  ),
  h("What he knew"),
  p(
    "Nothing in the ledger is clever. It says when it rained and who watered when it did not. It says which trees had sun in the morning. After three summers it begins to say what will happen next, and it is mostly right.",
  ),
  p(
    "That is the part worth copying. A street gets its trees in a week and keeps them by being looked at for ten years, by somebody who writes it down.",
  ),
  h("What is left"),
  p(
    "Thirty-six of the forty are alive. On a hot afternoon you can walk from the square to the river without leaving their shade, past the bakery, where number 7 still leans.",
  ),
];
const content: ItemContent = {
  itemId: "demo",
  blocks: ARTICLE,
  extractor: { name: "demo", version: "1" },
  quality: 1,
};
const entryContent: EntryContent = {
  entryId: "en1",
  origin: "feed",
  blocks: LEDGER,
  words: 260,
  feed: true,
  page: "possible",
  pageError: null,
  enclosures: [],
};

/** Only what the pictures open: any other read of the app gets no answer, so no fixture slips in. */
export const STORE = {
  now: NOW,
  files: {},
  answers: {
    "/me": { id: "demo", name: "Ada", admin: false },
    "/sync": {
      items: ITEMS,
      texts: ITEMS.map(({ id, updatedAt }) => ({ itemId: id, updatedAt })),
      highlights: HIGHLIGHTS,
      notes: NOTES,
      collections: [],
      collectionItems: [],
      sources: SOURCES.map(({ unreadCount: _count, ...rest }) => rest),
      entries: ENTRIES,
      gone: [],
      first: true,
      last: true,
      cursor: "demo",
      more: false,
    } satisfies SyncPage,
    "/up-next": {
      entries: [
        ["a1", "You highlighted two passages in it this morning"],
        ["a2", "Short enough for the train"],
        ["p1", "The numbers behind the tree piece"],
      ].map(([id, reason], n) => ({
        rank: n + 1,
        reason,
        item: ITEMS.find((found) => found.id === id),
      })),
    },
    "/items/*/content": content,
    "/items/*/enrichment": ENRICHMENT,
    "/entries/*/content": entryContent,
    "/connectors": { connectors: F.CONNECTORS },
    "/bulletin": { cards: CARDS, next: null } satisfies CardList,
    "/chat": { messages: [], keepDays: 7 } satisfies ChatHistory,
    "/encyclopedia": ENCYCLOPEDIA,
    "/pages": { pages: PAGES, next: null } satisfies PageList,
    "/pages/pg1": PAGE,
    "/collections": { collections: [], suggested: [] } satisfies CollectionList,
    "/items/*/collections": { collectionIds: [] },
    "/membership/card": {
      name: "Ada",
      memberSince: Date.UTC(2026, 11, 7, 9, 30),
      memberNumber: 7,
      items: 412,
      highlights: 1287,
      pages: 96,
    },
    "/push/key": { publicKey: null, apps: true },
  },
};
