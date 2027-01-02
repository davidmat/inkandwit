/**
 * A library made to be shown, for the landing page's pictures and the web manifest's (#784). The
 * fixtures beside it exist to draw every state, a failed save too; here everything reads well. It
 * is the library of the App Store's pictures (`apps/apple/scripts/store-demo.ts`), so the product
 * looks like one thing: every work, site and person in it is made up. The harness asks for it with
 * `localStorage["screens.show"]` (`toBeShown`).
 */
import type {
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
  bulletin: async () => ({ cards: [], next: null }),
});
