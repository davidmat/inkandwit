/**
 * A library made to be shown, for the landing page's pictures and the web manifest's (#784). The
 * fixtures beside it exist to draw every state, a failed save too; here everything reads well. It
 * is the library of the App Store's pictures (`apps/apple/scripts/store-demo.ts`), so the product
 * looks like one thing: every work, site and person in it is made up. The harness asks for it with
 * `localStorage["screens.show"]` (`toBeShown`).
 */
import type {
  Card,
  CardList,
  EncyclopediaIndex,
  Item,
  ItemContent,
  ItemEnrichment,
  Page,
  SyncPage,
  UpNext,
} from "@library/schema";
import { STORE } from "../../apple/scripts/store-demo";
import type { Api } from "../src/api";

/** What each made-up site is called: its address is under `.example`, which a picture hides. */
const NAMES: Record<string, string> = {
  "leafandkerb.example": "Leaf & Kerb",
  "quietdesk.example": "The Quiet Desk",
  "paperandthread.example": "Paper & Thread",
  "cityclimate.example": "City Climate Review",
  "lowtide.example": "Low Tide Radio",
  "marketsquare.example": "The Market Square",
  "crumbandcrust.example": "Crumb & Crust",
};
const named = (item: Item): Item => ({ ...item, site: NAMES[item.site ?? ""] ?? item.site });

const answers = STORE.answers;
const { items, highlights, notes } = answers["/sync"] as SyncPage;
const ITEMS = items.map(named);
const byId = (id: string): Item => {
  const item = ITEMS.find((one) => one.id === id);
  if (!item) throw new Error(`The library to be shown has no item ${id}.`);
  return item;
};
const shelf = (name?: Item["shelf"]) => ITEMS.filter((item) => !name || item.shelf === name);
const UP_NEXT: UpNext = {
  entries: [
    ["a1", "42% in, and you highlighted two passages this morning."],
    ["p1", "The numbers behind the essay you are reading."],
    ["a2", "Short enough for the train."],
    ["rec1", "Matches what you listen to from Low Tide Radio."],
    ["a3", "You asked for more on small towns."],
  ].map(([id = "", reason = ""], n) => ({ rank: n + 1, reason, item: byId(id) })),
};

const HOUR = 3_600_000;
const card = (over: Partial<Card> & Pick<Card, "id" | "kind" | "body">): Card => ({
  ...((answers["/bulletin"] as CardList).cards[0] as Card),
  state: "seen",
  refs: [],
  actions: [],
  lines: [],
  acquisition: null,
  answer: null,
  createdAt: STORE.now - 2 * HOUR,
  updatedAt: STORE.now - 2 * HOUR,
  ...over,
});
/**
 * The Bulletin as the landing page shows it (decision 1958): what only the Librarian makes. Two
 * sources that disagree, each quoted with where it is from, and something to read next with what
 * in the library it builds on. They say what the page "Street trees" says of the same sources.
 */
const CARDS: Card[] = [
  card({
    id: "k1",
    kind: "contradiction",
    state: "new",
    body: "Two of your sources disagree about narrow streets. The field guide would rather have a tree in a pot than no tree. The measurements say a pot gives almost no shade.",
    refs: [
      {
        type: "item",
        id: "s1",
        label: byId("s1").title ?? "",
        quote: "Where pipes leave no room below, a large pot is better than no tree at all",
      },
      {
        type: "item",
        id: "p1",
        label: byId("p1").title ?? "",
        quote: "No tree in a pot grew a crown wide enough to cool the pavement under it",
      },
    ],
    actions: [
      { key: "noted", label: "Noted" },
      { key: "not_useful", label: "Not useful" },
    ],
    createdAt: STORE.now - HOUR,
    updatedAt: STORE.now - HOUR,
  }),
  card({
    id: "k2",
    kind: "acquisition",
    body: "None of your sources says what a street loses after an old tree is felled. This study followed one street for ten years.",
    refs: [{ type: "page", id: "pg1", label: "Street trees" }],
    actions: [
      { key: "accept", label: "Accept" },
      { key: "decline", label: "Decline" },
    ],
    acquisition: {
      id: "aq1",
      url: "https://cityclimate.example/after-the-planes",
      title: "Ten years after the plane trees",
      reason: "Fills a gap your page on street trees names.",
      origin: "web_search",
      entryId: null,
      highlightId: null,
      state: "pending",
      itemId: null,
      decidedAt: null,
      createdAt: STORE.now - 3 * HOUR,
    },
    createdAt: STORE.now - 3 * HOUR,
    updatedAt: STORE.now - 3 * HOUR,
  }),
  card({
    id: "k5",
    kind: "connection",
    body: "The harbour pilots and the clerk with the ledger do the same work: they write down what they see, for whoever comes next.",
    refs: [
      { type: "item", id: "rec1", label: byId("rec1").title ?? "" },
      { type: "item", id: "a1", label: byId("a1").title ?? "" },
    ],
    actions: [
      { key: "noted", label: "Noted" },
      { key: "not_useful", label: "Not useful" },
    ],
    createdAt: STORE.now - 26 * HOUR,
    updatedAt: STORE.now - 26 * HOUR,
  }),
];

/** What the pictures open, over the harness's own stand-in for everything else. */
export const show = (api: Api): Api => ({
  ...api,
  me: async () => ({ id: "u1", name: "Ada", admin: false }),
  shelves: async () => ({
    reading: shelf("reading").length,
    reference: shelf("reference").length,
    stacks: 0,
    done: 0,
    all: ITEMS.length,
    deleted: 0,
  }),
  listItems: async (page = {}) => ({
    items: page.view === "deleted" ? [] : shelf(page.shelf),
    next: null,
  }),
  upNext: async () => UP_NEXT,
  getItem: async (id) => byId(id),
  opened: async (id) => byId(id),
  saveProgress: async (id) => byId(id),
  getContent: async (id) => ({ ...(answers["/items/*/content"] as ItemContent), itemId: id }),
  getEnrichment: async (id) => ({
    ...(answers["/items/*/enrichment"] as ItemEnrichment),
    itemId: id,
  }),
  listHighlights: async () => ({ highlights, notes }),
  itemLinks: async () => ({ links: [] }),
  listCollections: async () => ({ collections: [], suggested: [] }),
  itemCollections: async () => [],
  encyclopedia: async () => answers["/encyclopedia"] as EncyclopediaIndex,
  page: async () => answers["/pages/pg1"] as Page,
  // The board is drawn where it is the picture. Everywhere else it is empty, as it was when the
  // other pictures were drawn, so that none of them gains a count in its sidebar.
  bulletin: async () => ({
    cards: location.pathname === "/bulletin" ? CARDS : [],
    next: null,
  }),
});
