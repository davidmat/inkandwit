import type { Block } from "@library/schema";
import { describe, expect, it } from "vitest";
import { blocksToMarkdown, markdownToBlocks } from "../src/markdown";
import { scorePage } from "../src/scoring";

describe("markdownToBlocks", () => {
  it("keeps the text and target of reference-style links", () => {
    expect(
      markdownToBlocks(
        "Read [the guide][g] and [this][missing].\n\n[g]: https://example.com/guide",
      ),
    ).toEqual([
      {
        type: "paragraph",
        content: [
          { text: "Read " },
          { text: "the guide", href: "https://example.com/guide" },
          { text: " and [this][missing]." },
        ],
      },
    ]);
  });
});

describe("blocksToMarkdown", () => {
  it("escapes markup characters and wraps a bold run once", () => {
    expect(
      blocksToMarkdown([
        {
          type: "paragraph",
          content: [
            { text: "f(", marks: ["bold"] },
            { text: "a", marks: ["bold", "italic"] },
            { text: ", ", marks: ["bold"] },
            { text: "**kw", marks: ["bold", "italic"] },
            { text: ")", marks: ["bold"] },
            { text: " sets `_x` in snake_case" },
          ],
        },
      ]).trim(),
    ).toBe("**f(*a*, *\\*\\*kw*)** sets \\`\\_x\\` in snake_case");
  });

  it("writes what a picture shows after its caption, as words that are not the page's", () => {
    const image: Block = { type: "image", src: "a.png", alt: "", description: "Birds, by year." };
    expect(blocksToMarkdown([{ ...image, caption: [{ text: "Fig. 1" }] }, image])).toBe(
      "Fig. 1\n\n*Picture: Birds, by year.*\n\n*Picture: Birds, by year.*\n",
    );
  });

  it("writes an image's caption as a paragraph", () => {
    expect(
      blocksToMarkdown([
        { type: "image", src: "a.png", alt: "", caption: [{ text: "Fig. 1" }] },
      ]).trim(),
    ).toBe("Fig. 1");
  });
});

describe("scorePage", () => {
  it("does not count a repeated fragment more than once towards a split block", () => {
    const expected = markdownToBlocks(
      "The quick brown fox jumps over the lazy dog while the slow green turtle naps under an old oak tree.",
    );
    const repeated = Array.from({ length: 5 }, () => ({
      type: "paragraph" as const,
      content: [{ text: "The quick brown fox jumps" }],
    }));
    expect(scorePage(expected, repeated).recall).toBe(0);
  });
});

describe("an empty table (#277)", () => {
  it("writes nothing instead of throwing", () => {
    expect(() => blocksToMarkdown([{ type: "table", rows: [] }])).not.toThrow();
  });
});
