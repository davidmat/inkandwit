import { describe, expect, it } from "vitest";
import { highestUsage } from "../../src/reserve";

describe("what a relate case may use (#280)", () => {
  it("holds a concept page's 1,500 tokens, and both calls of a pair", () => {
    const concept = highestUsage(
      "relate",
      { id: "c", kind: "concept", title: "Queues", passages: ["one", "two"] },
      null as never,
    );
    expect(concept.output).toBe(1_500);
    const pair = highestUsage(
      "relate",
      { id: "p", kind: "pair", a: "one", b: "two", relation: null },
      null as never,
    );
    expect(pair.output).toBe(850);
    expect(pair.input).toBeGreaterThan(2 * 2_000);
  });
});
