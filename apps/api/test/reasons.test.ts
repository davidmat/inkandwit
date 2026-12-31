import { describe, expect, it } from "vitest";
import { OUR_FAULT, plainOrNone, plainReason } from "../src/reasons";

describe("why a stage failed, as a member is told", () => {
  it("keeps a reason written for the member", () => {
    for (const reason of [
      "the page answered 404",
      "its captions could not be read",
      "it did not finish in 3 attempts",
      "This post is not on X any more.",
    ])
      expect(plainReason(reason)).toBe(reason);
  });

  it("says one sentence where the words are a system's", () => {
    for (const words of [
      "D1_ERROR: x_capture_posts is not in a member's store (decision 1004)",
      "D1_ERROR: no such table: items: SQLITE_ERROR",
      "text.replace is not a function",
      "Cannot read properties of undefined (reading 'id')",
      "Network connection lost.",
      "Durable Object reset because its code was updated.",
    ])
      expect(plainReason(words)).toBe(OUR_FAULT);
    expect(plainOrNone(null)).toBeNull();
  });
});
