/** The demo API's answers for its shelves, its Collections and what was deleted. */

import type { ItemQuery, Shelf } from "@library/schema";
import type { LibraryApi } from "../../src/api/library.ts";
import * as F from "../fixtures.ts";
import { data, found, ok, state } from "../state.ts";

/** A library of many Collections, for the screen that finds one by its name (decision 835). */
const crowded = () => localStorage.getItem("screens.collections") === "many";

/** A Reading shelf of 180 rows, each page of which takes a moment, as over a network (#870). */
const long = () => localStorage.getItem("screens.library") === "long";
const PAGE_TAKES_MS = 400;

const longPage = async ({ limit = 50, before, order }: Partial<ItemQuery>) => {
  await new Promise((resolve) => setTimeout(resolve, PAGE_TAKES_MS));
  const from = before ? Number(before) : 0;
  const next = from + limit < F.LONG.length ? String(from + limit) : null;
  return { items: inOrder(F.LONG, order).slice(from, from + limit), next };
};

/** The library's items: all of them, or all but the Reading shelf's once that is read through. */
const kept = () =>
  state === "nothing-to-read" ? F.ITEMS.filter((i) => i.shelf !== "reading") : F.ITEMS;

/** The fixtures are newest first. */
const inOrder = <T>(items: T[], order?: ItemQuery["order"]) =>
  order === "oldest" ? items.toReversed() : items;

const shelfItems = (shelf?: Shelf) => kept().filter((i) => (shelf ? i.shelf === shelf : true));

const counts = () => ({
  reading: long() ? F.LONG.length : shelfItems("reading").length,
  reference: shelfItems("reference").length,
  stacks: shelfItems("stacks").length,
  done: shelfItems("done").length,
  all: kept().length,
  deleted: F.DELETED.length,
});

export const libraryDemo: LibraryApi = {
  listItems: (page = {}) =>
    page.view === "deleted"
      ? data({ items: F.DELETED, next: null }, { items: [], next: null })
      : long()
        ? longPage(page)
        : data(
            { items: inOrder(shelfItems(page.shelf), page.order), next: null },
            { items: [], next: null },
          ),
  shelves: () =>
    data(counts(), { reading: 0, reference: 0, stacks: 0, done: 0, all: 0, deleted: 0 }),
  upNext: () =>
    state === "nothing-to-read"
      ? ok({ entries: [] })
      : data(
          {
            entries: [
              // The reasons are the API's own (`score()` in apps/api/src/review.ts), and the order is
              // its ranking, which is not the list's: the list is newest first.
              {
                rank: 1,
                reason: "42% in, and it matches your Topic AI agents.",
                item: found("a1"),
              },
              {
                rank: 2,
                reason: "60% in, and rated highly relevant when you saved it.",
                item: found("p1"),
              },
              { rank: 3, reason: "Matches Martin Kleppmann's writing.", item: found("a2") },
              { rank: 4, reason: "Matches what you read on x.com.", item: found("t1") },
              {
                rank: 5,
                reason: "Back from the Archive: related to what you just read.",
                item: { ...found("s2"), resurfaced: true },
              },
            ],
          },
          { entries: [] },
        ),
  moveToShelf: async (id, shelf) => ({ ...found(id), shelf }),
  deleteItem: () => ok(undefined),
  restoreItem: async (id) => found(id),
  deleteItemPermanently: () => ok(undefined),
  emptyDeleted: () => ok(0),
  updateItem: async (id) => found(id),
  listCollections: (forItem) =>
    ok({
      collections:
        state === "empty"
          ? []
          : crowded()
            ? [...F.COLLECTIONS, ...F.MORE_COLLECTIONS]
            : F.COLLECTIONS,
      suggested: forItem ? ["c1"] : [],
    }),
  createCollection: (name) => ok({ ...(F.COLLECTIONS[0] as F.CollectionT), id: "new", name }),
  getCollection: (id) =>
    data(
      {
        collection: F.COLLECTIONS.find((c) => c.id === id) ?? (F.COLLECTIONS[0] as F.CollectionT),
        // As many as the list says it holds.
        items: [found("a1"), found("t1"), found("v1"), found("r1")].slice(
          0,
          F.COLLECTIONS.find((c) => c.id === id)?.itemCount ?? 4,
        ),
      },
      {
        collection: F.COLLECTIONS.find((c) => c.id === id) ?? (F.COLLECTIONS[0] as F.CollectionT),
        items: [],
      },
    ),
  updateCollection: (id) => ok(F.COLLECTIONS.find((c) => c.id === id) as F.CollectionT),
  deleteCollection: () => ok(undefined),
  restoreCollection: (id) => ok(F.COLLECTIONS.find((c) => c.id === id) as F.CollectionT),
  itemCollections: (id) => ok(id === "a1" ? ["c1"] : []),
  setItemCollections: (_id, ids) => ok(ids),
  removeFromCollection: () => ok(undefined),
  addToCollection: () => ok(undefined),
  topics: () => ok({ topics: [] }),
};
