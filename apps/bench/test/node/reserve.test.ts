import { RECIPE_MAX_TOKENS, THINKING_ROOM } from "@library/ai";
import { describe, expect, it } from "vitest";
import { highestUsage } from "../../src/reserve";

describe("what a relate case may use (#280)", () => {
  it("holds a concept page's 1,500 tokens and both calls of a pair, each with room to think", () => {
    const concept = highestUsage(
      "relate",
      { id: "c", kind: "concept", title: "Queues", passages: ["one", "two"] },
      null as never,
    );
    expect(concept.output).toBe(1_500 + THINKING_ROOM);
    const pair = highestUsage(
      "relate",
      { id: "p", kind: "pair", a: "one", b: "two", relation: null },
      null as never,
    );
    expect(pair.output).toBe(850 + 2 * THINKING_ROOM);
    expect(pair.input).toBeGreaterThan(2 * 2_000);
  });
});

describe("what a recipe case may use (#526)", () => {
  it("holds the outline that is sent, not the page, and the recipe with room to think", () => {
    const page = "<p>words</p>".repeat(10_000);
    const used = highestUsage(
      "recipe",
      { id: "r", outline: "a list", page } as never,
      null as never,
    );
    expect(used.output).toBe(RECIPE_MAX_TOKENS + THINKING_ROOM);
    expect(used.input).toBeLessThan(3_000);
  });
});
