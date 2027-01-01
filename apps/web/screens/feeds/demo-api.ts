/** The demo API's answers for the subscriptions and their entries. */

import type { FeedsApi } from "../../src/api/feeds.ts";
import { ApiError } from "../../src/api.ts";
import { NOT_THERE } from "../../src/failures.ts";
import * as F from "../fixtures.ts";
import { data, fail, never, ok, state } from "../state.ts";

/** An entry that came after the page was opened, once a screen asks for it (`screens.arrived`). */
const arrived = () => {
  const [first] = F.ENTRIES;
  return first && localStorage.getItem("screens.arrived") !== null
    ? [{ ...first, id: "en0", title: "A new post", readAt: null, sortAt: F.NOW + 1 }]
    : [];
};

export const feedsDemo: FeedsApi = {
  connectors: () => ok({ connectors: F.CONNECTORS }),
  sources: () =>
    data(
      {
        sources: F.SOURCES.map((s) => ({
          ...s,
          unreadCount: s.unreadCount + arrived().filter((e) => e.sourceId === s.id).length,
        })),
      },
      { sources: [] },
    ),
  subscribe: () => fail(),
  // A site with a feed of posts, one of links that is followed already, and one of comments.
  discoverSources: (_kind, settings) =>
    ok(
      settings.url?.includes("followed")
        ? {
            problem: null,
            sources: F.DISCOVERY.sources.slice(1, 2).map((found) => ({ ...found, self: true })),
          }
        : settings.url?.includes("no-feed")
          ? { problem: null, sources: [] }
          : F.DISCOVERY,
    ),
  // A site with no feed, and the one made of its page.
  makeSource: () => ok(F.MADE),
  unsubscribe: () => ok(undefined),
  checkSources: () => ok({ sources: [] }),
  entries: (query = {}) => {
    const inFolder = (sourceId: string) =>
      F.SOURCES.find((s) => s.id === sourceId)?.folder === query.folder;
    const entries = [...arrived(), ...F.ENTRIES].filter(
      (e) =>
        (!query.source || e.sourceId === query.source) &&
        (!query.folder || inFolder(e.sourceId)) &&
        (query.q ?? "")
          .toLowerCase()
          .split(/\s+/)
          .every((word) => `${e.title} ${e.sourceTitle}`.toLowerCase().includes(word)) &&
        (query.view === "unread"
          ? e.readAt === null
          : query.view === "saved"
            ? e.state === "saved"
            : true),
    );
    return data({ entries, next: null, asOf: Date.UTC(2026, 11, 9) }, { entries: [], next: null });
  },
  saveEntry: () => fail(),
  entry: (id) => {
    const found =
      F.ENTRIES.find((e) => e.id === id) ??
      (id === "en9" && F.ENTRIES[0]
        ? { ...F.ENTRIES[0], id, title: "Datasette 1.0 is out", state: "expired" as const }
        : undefined);
    return found ? data(found, found) : Promise.reject(new ApiError(404, NOT_THERE));
  },
  // en9 has expired while it was open.
  entryContent: (id, origin = "auto") =>
    id === "en9"
      ? Promise.reject(new ApiError(410, "this entry has expired"))
      : state === "loading"
        ? never()
        : state === "error"
          ? fail()
          : ok(F.entryContent(id, origin)),
  markEntryRead: (id, read) => {
    const found = F.ENTRIES.find((e) => e.id === id) ?? F.ENTRIES[0];
    if (!found) return fail();
    return ok({ ...found, readAt: read ? F.NOW : null });
  },
  markAllRead: () => ok({ marked: 3, ids: F.ENTRIES.slice(0, 3).map((e) => e.id) }),
  markTheseRead: (ids) => ok({ marked: ids.length }),
  updateFolder: () => ok({ sources: 2 }),
  updateSource: () => fail(),
  importSources: () =>
    ok({
      sources: [
        {
          address: "https://jvns.ca/atom.xml",
          title: "Julia Evans",
          outcome: "added",
          reason: null,
          sourceId: "src9",
        },
        {
          address: "https://simonwillison.net/atom/everything/",
          title: "Simon Willison’s Weblog",
          outcome: "subscribed",
          reason: null,
          sourceId: "src1",
        },
        {
          address: "feed://old.example.org/rss",
          title: "Old blog",
          outcome: "refused",
          reason: "Feed or site address must be a web address",
          sourceId: null,
        },
      ],
    }),
  exportSources: () => fail(),
};
