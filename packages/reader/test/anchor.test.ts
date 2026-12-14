import type { Block } from "@library/schema";
import { describe, expect, it } from "vitest";
import { anchor, contentText, describe as describeSpan, FUZZY_BUDGET, reanchor } from "../src/text";

const para = (text: string): Block => ({ type: "paragraph", content: [{ text }] });

function selectorIn(text: string, quote: string, occurrence = 0) {
  let at = -1;
  for (let i = 0; i <= occurrence; i++) at = text.indexOf(quote, at + 1);
  return describeSpan(text, { start: at, end: at + quote.length });
}

describe("anchoring", () => {
  const original = contentText([
    para("Highlights are anchored to the canonical text."),
    para("The snapshot is the canonical text for highlights, and each stores its context."),
    para("A closing paragraph."),
  ]);

  it("keeps a highlight where it was when nothing changed", () => {
    const selector = selectorIn(original, "each stores its context");
    expect(anchor(original, selector)).toEqual(selector.position);
  });

  it("re-anchors after the surrounding text changed", () => {
    const selector = selectorIn(original, "the canonical text for highlights");
    const regenerated = contentText([
      para("An introduction that the old extractor missed entirely."),
      para("Highlights are anchored to the canonical text."),
      para(
        "Today, the snapshot is the canonical text for highlights; every one keeps its context.",
      ),
      para("A closing paragraph."),
    ]);
    const moved = reanchor(regenerated, selector);
    expect(moved.position).not.toBeNull();
    expect(moved.quote).toBe("the canonical text for highlights");
    expect(regenerated.slice(moved.position?.start, moved.position?.end)).toBe(moved.quote);
    expect(moved.position?.start).toBeGreaterThan(selector.position?.start ?? 0);
    expect(moved.prefix.endsWith("Today, the snapshot is ")).toBe(true);
  });

  it("picks the occurrence whose context matches when the quote repeats", () => {
    const text = contentText([
      para("First: the canonical text matters."),
      para("Second: the canonical text decides."),
    ]);
    const selector = selectorIn(text, "the canonical text", 1);
    const regenerated = contentText([
      para("Zeroth: the canonical text again."),
      para("First: the canonical text matters."),
      para("Second: the canonical text decides."),
    ]);
    const found = anchor(regenerated, selector);
    expect(regenerated.slice(found?.start, (found?.end ?? 0) + 8)).toBe(
      "the canonical text decides",
    );
  });

  it("finds a quote whose own text changed slightly", () => {
    const selector = selectorIn(original, "The snapshot is the canonical text for highlights");
    const regenerated = contentText([
      para("Highlights are anchored to the canonical text."),
      para("The snapshot is the canonical text for all highlights, and each stores its context."),
    ]);
    const moved = reanchor(regenerated, selector);
    expect(moved.quote).toBe("The snapshot is the canonical text for all highlights");
  });

  it("keeps a code highlight's exact whitespace when the code moved", () => {
    const code = "def f(x):\n    if x:\n\treturn 1\n    return 0";
    const text = contentText([para("Intro."), { type: "code", language: "python", text: code }]);
    const selector = selectorIn(text, "    if x:\n\treturn 1\n");
    const regenerated = contentText([
      para("A new intro paragraph that shifts everything."),
      { type: "code", language: "python", text: code },
    ]);
    expect(reanchor(regenerated, selector).quote).toBe("    if x:\n\treturn 1\n");
  });

  it("gives up on a passage that is gone, keeping the quote", () => {
    const selector = selectorIn(original, "each stores its context");
    const regenerated = contentText([
      para("Completely different content now."),
      para("Nothing else."),
    ]);
    const result = reanchor(regenerated, selector);
    expect(result.position).toBeNull();
    expect(result.quote).toBe("each stores its context");
  });

  it("does not fuzzily match a short quote without its context", () => {
    const text = contentText([para("A cat sat here.")]);
    const selector = selectorIn(text, "cat sat");
    expect(anchor(contentText([para("The bat sat there, somewhere else.")]), selector)).toBeNull();
  });
});

describe("context around emoji (#277)", () => {
  it("never keeps half of a character in a stored prefix or suffix", () => {
    // 32 code units either side of the quote fall between the two halves of an emoji.
    const text = `${"🙂".repeat(20)}ab quote ${"🙂".repeat(20)}`;
    const start = text.indexOf("quote");
    const selector = describeSpan(text, { start, end: start + 5 });
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    expect(selector.prefix).not.toMatch(lone);
    expect(selector.suffix).not.toMatch(lone);
    expect(selector.prefix.endsWith("ab ")).toBe(true);
  });
});

describe("fuzzy anchoring's budget (#252)", () => {
  // A quote with one letter changed, so only the fuzzy search can find it.
  const passage = "the passage the owner highlighted, a little changed since ".repeat(4);
  const changed = passage.replace("little", "lettle");

  it("still finds a changed passage in a long text within the budget", () => {
    const text = `${"filler words go here ".repeat(20_000)}${passage}${"more filler ".repeat(1_000)}`;
    expect(text.length * Math.ceil(changed.length / 32)).toBeLessThan(FUZZY_BUDGET);
    expect(anchor(text, { quote: changed, prefix: "", suffix: "", position: null })).not.toBeNull();
  });

  it("searches a text just under the budget quickly", () => {
    const quote = changed.repeat(4);
    const words = Math.ceil(quote.length / 32);
    const text = `${"filler words go here ".repeat(1_000)}${passage.repeat(4)}`.padEnd(
      Math.floor(FUZZY_BUDGET / words) - 1,
      " ",
    );
    const start = performance.now();
    expect(anchor(text, { quote, prefix: "", suffix: "", position: null })).not.toBeNull();
    // About 0.2 s on a laptop; the bound leaves room for a slow CI runner.
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("past the budget, still finds a passage that moved a little from its old place", () => {
    const quote = changed.repeat(60);
    const words = Math.ceil(quote.length / 32);
    const lead = "filler words go here ".repeat(1_000);
    const text = `${lead}${passage.repeat(60)}`.padEnd(Math.ceil(FUZZY_BUDGET / words) * 3, " ");
    // Stored before 500 characters were added ahead of it.
    const position = { start: lead.length - 500, end: lead.length - 500 + quote.length };
    const start = performance.now();
    const found = anchor(text, { quote, prefix: "", suffix: "", position });
    expect(found?.start).toBe(lead.length);
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("counts a passage as lost past the budget, without searching", () => {
    const quote = changed.repeat(60);
    const text = `${"filler words go here ".repeat(1_000)}${passage.repeat(60)}`;
    const words = Math.ceil(quote.length / 32);
    const big = text.padEnd(Math.ceil(FUZZY_BUDGET / words) + 1, " ");
    const start = performance.now();
    expect(anchor(big, { quote, prefix: "", suffix: "", position: null })).toBeNull();
    expect(performance.now() - start).toBeLessThan(500);
  });
});
