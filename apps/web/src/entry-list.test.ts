import type { Entry } from "@library/schema";
import { describe, expect, it } from "vitest";
import { hasPlaceFor, merged, newIn, reaches, withRow } from "./entry-list";

/** An entry by where it stands: `e(5)` is above `e(4)`. */
const e = (at: number, over: Partial<Entry> = {}): Entry => ({
  id: `e${at}`,
  sourceId: "s1",
  sourceTitle: null,
  readAt: null,
  contentKind: "full",
  image: null,
  url: "https://example.org/",
  title: null,
  author: null,
  publishedAt: null,
  summary: null,
  state: "unread",
  itemId: null,
  expiresAt: 0,
  createdAt: 0,
  updatedAt: 0,
  sortAt: at,
  ...over,
});
const ids = (rows: Entry[]) => rows.map((row) => row.id).join(" ");

describe("a list of Feeds that takes in what came (decision 1680)", () => {
  it("puts an entry where the API lists it, by id where two share a time", () => {
    expect(ids(withRow([e(5), e(3)], e(4)))).toBe("e5 e4 e3");
    expect(ids(withRow([e(5), e(3)], e(1)))).toBe("e5 e3 e1");
    expect(ids(withRow([e(5, { id: "b" })], e(5, { id: "a" })))).toBe("a b");
  });

  it("knows the place of an entry only as far down as the list was loaded", () => {
    expect(hasPlaceFor([e(5), e(3)], "3.e3", e(4))).toBe(true);
    expect(hasPlaceFor([e(5), e(3)], "3.e3", e(2))).toBe(false);
    expect(hasPlaceFor([e(5), e(3)], null, e(2))).toBe(true);
  });

  it("keeps the rows that were read, and adds what is new among them", () => {
    const read = e(5, { readAt: 9 });
    const all = merged([read, e(3)], "3.e3", { entries: [e(6), e(4), e(3)], next: "3.e3" });
    expect(ids(all.entries)).toBe("e6 e5 e4 e3");
    expect(all.entries[1]).toBe(read);
    expect(ids(newIn([read, e(3)], "3.e3", { entries: [e(6), e(2)], next: null }))).toBe("e6");
  });

  it("does not undo a row that changed after the answer was made", () => {
    const now = e(5, { readAt: 9, updatedAt: 9 });
    expect(merged([now], null, { entries: [e(5, { updatedAt: 1 })], next: null }).entries).toEqual([
      now,
    ]);
    const newer = e(5, { title: "Corrected", updatedAt: 10 });
    expect(merged([now], null, { entries: [newer], next: null }).entries).toEqual([newer]);
  });

  it("keeps its own next page while the answer ends above its last row, and takes the deeper one", () => {
    const rows = [e(5), e(4), e(3)];
    const short = { entries: [e(6), e(5)], next: "5.e5" };
    expect(reaches(short, rows)).toBe(false);
    expect(merged(rows, "3.e3", short)).toMatchObject({ next: "3.e3" });
    const deep = { entries: [e(6), e(5), e(4), e(3), e(2)], next: "2.e2" };
    expect(reaches(deep, rows)).toBe(true);
    const all = merged(rows, "3.e3", deep);
    expect([ids(all.entries), all.next]).toEqual(["e6 e5 e4 e3 e2", "2.e2"]);
  });

  it("starts again where nobody knows what is between", () => {
    const fresh = { entries: [e(9), e(8)], next: "8.e8" };
    expect(merged([e(5)], null, fresh)).toBe(fresh);
  });
});
