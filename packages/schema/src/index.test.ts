import { describe, expect, it } from "vitest";
import { Health, PageRevision, ShelfCounts } from "./index";

describe("Health", () => {
  it("accepts a deployed commit", () => {
    expect(Health.parse({ status: "ok", commit: "abc1234", environment: "staging" })).toBeTruthy();
  });

  it("rejects an empty commit", () => {
    expect(() => Health.parse({ status: "ok", commit: "", environment: "staging" })).toThrow();
  });
});

describe("ShelfCounts", () => {
  it("reads an answer kept from before Deleted was counted, so the Library opens from it offline", () => {
    const kept = { reading: 2, reference: 1, stacks: 0, done: 3, all: 6 };
    expect(ShelfCounts.parse(kept)).toEqual({ ...kept, deleted: 0 });
    expect(ShelfCounts.parse({ ...kept, deleted: 4 }).deleted).toBe(4);
  });
});

describe("PageRevision", () => {
  it("reads a page kept from before a revision told why, so it opens offline", () => {
    const kept = { revision: 2, cause: "compile", activityId: null, createdAt: 1 };
    expect(PageRevision.parse(kept)).toEqual({ ...kept, reason: null });
  });
});
