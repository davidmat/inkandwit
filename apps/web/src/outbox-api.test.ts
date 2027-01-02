import type { Entry, Highlight, Item, Note, ShelfCounts, Source } from "@library/schema";
import { describe, expect, it } from "vitest";
import type { Change } from "./outbox";
import { givesUp, isWaiting, sendAgain } from "./outbox";
import {
  asWillBe,
  countsAsWillBe,
  entriesAsWillBe,
  listAsWillBe,
  notesAsWillBe,
  sourcesAsWillBe,
  upNextAsWillBe,
} from "./outbox-api";

const highlight = (id: string) => ({ id, itemId: "a1" }) as Highlight;
const note = (id: string, targetId: string, body = "b") =>
  ({ id, itemId: null, targetType: "highlight", targetId, body }) as Note;
const change = (kind: Change["kind"], subject: string, shown?: unknown) =>
  ({ kind, subject, shown }) as Change;

describe("the outbox in the app", () => {
  it("shows an item's highlights and notes as they will be", () => {
    const shown = asWillBe(
      {
        highlights: [highlight("h1"), highlight("h2")],
        notes: [note("n1", "h1"), note("n2", "h2")],
      },
      "a1",
      [
        change("highlight", "a1", highlight("waiting-1")),
        change("note", "waiting-1", note("waiting-2", "waiting-1")),
        change("note", "other-item-highlight", note("waiting-3", "elsewhere")),
        change("note-edit", "n1", note("n1", "h1", "edited")),
        change("delete", "h2"),
      ],
    );
    expect(shown.highlights.map((h) => h.id)).toEqual(["h1", "waiting-1"]);
    expect(shown.notes.map((n) => `${n.id}:${n.body}`)).toEqual(["n1:edited", "waiting-2:b"]);
  });

  it("sends again only what may succeed later", () => {
    const answer = (status: number, headers: Record<string, string> = {}) =>
      new Response(null, { status, headers });
    expect(sendAgain(answer(503))).toBe(true);
    expect(sendAgain(answer(429))).toBe(true);
    expect(sendAgain(answer(409, { "Retry-After": "1" }))).toBe(true);
    expect(sendAgain(answer(409))).toBe(false);
    expect(sendAgain(answer(404))).toBe(false);
    expect(sendAgain(answer(422))).toBe(false);
  });

  it("tells a waiting id from a real one", () => {
    expect(isWaiting("waiting-1")).toBe(true);
    expect(isWaiting("h1")).toBe(false);
    expect(isWaiting(null)).toBe(false);
  });

  it("gives up a change the API keeps failing only after a day and five tries", () => {
    const day = 24 * 3600_000;
    const start = 1_000_000;
    expect(givesUp({ failures: 5, firstFailedAt: start }, start + day - 1)).toBe(false);
    expect(givesUp({ failures: 4, firstFailedAt: start }, start + 2 * day)).toBe(false);
    expect(givesUp({ failures: 5, firstFailedAt: start }, start + day)).toBe(true);
    expect(givesUp({}, start + 2 * day)).toBe(false);
  });

  it("shows the notes on a page of the Encyclopedia as they will be (#960)", () => {
    const shown = notesAsWillBe([note("n1", "pg1"), note("n2", "pg1")], "pg1", [
      change("note", "pg1", note("waiting-1", "pg1", "offline")),
      change("note", "pg2", note("waiting-2", "pg2")),
      change("delete", "n2"),
    ]);
    expect(shown.map((n) => n.id)).toEqual(["n1", "waiting-1"]);
  });
});

describe("lists while a move waits (#959)", () => {
  const item = (id: string, shelf: Item["shelf"], more: Partial<Item> = {}) =>
    ({ id, shelf, type: "article", createdAt: 1, shelfChangedAt: 1, ...more }) as Item;
  const moved = (id: string, from: string, to: Item["shelf"], more?: Partial<Item>) => ({
    ...change("shelf", id, item(id, to, more)),
    from,
  });

  it("leaves out what moved away, and puts what came first", () => {
    const list = [item("1", "reading"), item("2", "reading")];
    const moves = [moved("1", "reading", "done"), moved("9", "stacks", "reading")];
    expect(listAsWillBe(list, { shelf: "reading" }, moves).map((i) => i.id)).toEqual(["9", "2"]);
  });

  it("gives what came its place by date in a list read oldest first (#877)", () => {
    const at = (id: string, createdAt: number) => item(id, "reading", { createdAt });
    const moves = [
      moved("between", "done", "reading", { createdAt: 5 }),
      moved("newest", "done", "reading", { createdAt: 9 }),
    ];
    const ids = (limit: number) =>
      listAsWillBe(
        [at("first", 1), at("last", 7)],
        { shelf: "reading", order: "oldest", limit },
        moves,
      ).map((i) => i.id);
    expect(ids(50)).toEqual(["first", "between", "last", "newest"]);
    // The page is full: what is newer than its last row is on a later one.
    expect(ids(2)).toEqual(["first", "between", "last"]);
  });

  it("leaves what moved away out of Up next", () => {
    const next = ["1", "2"].map((id, n) => ({
      rank: n + 1,
      reason: "",
      item: item(id, "reading"),
    }));
    const ranks = upNextAsWillBe(next, [moved("1", "reading", "done")]).map((e) => e.rank);
    expect(ranks).toEqual([2]);
  });

  it("goes by the last move of an item", () => {
    const moves = [moved("1", "reading", "done"), moved("1", "reading", "reading")];
    const shown = listAsWillBe([item("1", "reading")], { shelf: "reading" }, moves);
    expect(shown.map((i) => i.id)).toEqual(["1"]);
    const counts = { reading: 4, done: 2, reference: 0, stacks: 0, all: 6, deleted: 0 };
    expect(countsAsWillBe(counts as ShelfCounts, moves)).toEqual(counts);
  });

  it("marks the shelf where every item is listed, and adds none to a later page or a filter", () => {
    const moves = [moved("1", "reading", "done"), moved("9", "reading", "done")];
    expect(listAsWillBe([item("1", "reading")], {}, moves).map((i) => i.shelf)).toEqual(["done"]);
    expect(listAsWillBe([], { shelf: "done", before: "c" }, moves)).toEqual([]);
    expect(listAsWillBe([], { shelf: "done", type: "pdf" }, moves)).toEqual([]);
  });

  it("does not list an item it knows only the shelf of", () => {
    const bare = { ...change("shelf", "7", { id: "7", shelf: "done" }), from: "reading" };
    expect(listAsWillBe([], { shelf: "done" }, [bare])).toEqual([]);
  });

  it("counts the shelves as they will be, and leaves alone what it cannot tell", () => {
    const counts = { reading: 4, done: 2, reference: 1, stacks: 0, all: 7, deleted: 0 };
    const unknown = change("shelf", "3", item("3", "done"));
    expect(countsAsWillBe(counts as ShelfCounts, [moved("1", "reading", "done"), unknown])).toEqual(
      { ...counts, reading: 3, done: 3 },
    );
  });
});

describe("Feeds while a mark waits (#960)", () => {
  const entry = (id: string, readAt: number | null, sourceId = "s1") =>
    ({ id, readAt, sourceId }) as Entry;
  const marked = (id: string, from: string, readAt: number | null) => ({
    ...change("read", id, entry(id, readAt)),
    from,
  });

  it("leaves what was read out of the unread, and marks it in the others", () => {
    const answer = { entries: [entry("1", null), entry("2", null)], next: null };
    const marks = [marked("1", "unread", 5)];
    expect(entriesAsWillBe(answer, "unread", marks).entries.map((e) => e.id)).toEqual(["2"]);
    expect(entriesAsWillBe(answer, "all", marks).entries.map((e) => e.readAt)).toEqual([5, null]);
  });

  it("counts a source's unread as they will be", () => {
    const sources = [{ id: "s1", unreadCount: 3 }] as Source[];
    const count = (...changes: Change[]) => sourcesAsWillBe(sources, changes)[0]?.unreadCount;
    expect(count(marked("1", "unread", 5), marked("2", "unread", 5))).toBe(1);
    expect(count(marked("1", "read", null))).toBe(4);
    // Read, and unread again before it was sent.
    expect(count(marked("1", "unread", 5), marked("1", "unread", null))).toBe(3);
  });
});
