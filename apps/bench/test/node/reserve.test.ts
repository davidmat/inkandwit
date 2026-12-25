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

  it("holds the app's one call for a run that asks as the app does", () => {
    const one = highestUsage("summarise", c, null);
    expect(one.output).toBe(1_200 + THINKING_ROOM);
    expect(highestUsage("summarise", c, null, false)).toEqual(one);
  });

  it("holds both calls for a run that asks in two, with the text sent once", () => {
    const one = highestUsage("summarise", c, null);
    const two = highestUsage("summarise", c, null, true);
    expect(two.output).toBe(GIST_TOKENS + WHY_TOKENS + 2 * THINKING_ROOM);
    expect(two.input).toBeGreaterThan(one.input);
    // The second call is given the first's answer, not the item's text again: what it adds
    // is the same however long the text is.
    const long = { ...c, item: { ...c.item, text: c.item.text.repeat(4) } };
    expect(
      highestUsage("summarise", long, null, true).input -
        highestUsage("summarise", long, null).input,
    ).toBe(two.input - one.input);
  });
});
