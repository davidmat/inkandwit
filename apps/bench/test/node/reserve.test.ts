import { GIST_TOKENS, RECIPE_MAX_TOKENS, THINKING_ROOM, WHY_TOKENS } from "@library/ai";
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
    // The explanation is asked for once more when it cannot be read (decision 1802).
    expect(pair.output).toBe(1_400 + 3 * THINKING_ROOM);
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

describe("what a summarise case may use (decision 1000)", () => {
  const c = {
    id: "s",
    item: {
      title: "T",
      url: "https://example.com/",
      type: "article",
      text: "words ".repeat(2_000),
    },
    owner: { topics: [], recent: [] },
    expect: { language: "en", mentions: [] },
  };

  it("holds both of a summary's calls, with the text sent once", () => {
    const two = highestUsage("summarise", c, null);
    expect(two.output).toBe(GIST_TOKENS + WHY_TOKENS + 2 * THINKING_ROOM);
    // The second call is given the first's answer, not the item's text again: a text four times
    // as long adds its own length once.
    const long = { ...c, item: { ...c.item, text: c.item.text.repeat(4) } };
    const more = highestUsage("summarise", long, null).input - two.input;
    expect(more).toBeGreaterThan(0);
    expect(more).toBeLessThan(2 * two.input);
  });
});
