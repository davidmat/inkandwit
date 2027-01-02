import { expect, it } from "vitest";
import { pageLines, pagePassage, pageWords } from "../src/page";

const BODY = `Tools and checks around a model. [item:a1] [highlight:h1] They **may** not last. [note:n1]

## Will it last

- One thread says so. [item:t1]
- Another does not.

- A list of its own.
[figure:h2]
After the figure.`;

it("reads a page's lines, with its citations apart from its words", () => {
  expect(pageLines(BODY)).toEqual([
    {
      type: "paragraph",
      parts: [
        "Tools and checks around a model.",
        { cite: "item:a1" },
        { cite: "highlight:h1" },
        " They may not last.",
        { cite: "note:n1" },
      ],
    },
    { type: "heading", text: "Will it last" },
    {
      type: "list",
      items: [["One thread says so.", { cite: "item:t1" }], ["Another does not."]],
    },
    { type: "list", items: [["A list of its own."]] },
    { type: "figure", highlight: "h2" },
    { type: "paragraph", parts: ["After the figure."] },
  ]);
  expect(pageLines("")).toEqual([]);
});

it("gives a selected passage with the words around it", () => {
  expect(pagePassage(BODY, "  \n ")).toBeNull();
  const passage = pagePassage(BODY, "One thread\nsays so.");
  expect(passage?.quote).toBe("One thread says so.");
  expect(pageWords(BODY)).toContain(`${passage?.prefix}One thread says so.${passage?.suffix}`);
  // Bold is not drawn, so its marks are in no passage.
  expect(pagePassage(BODY, "They may not")).toEqual({
    quote: "They may not",
    prefix: "Tools and checks around a model. ",
    suffix: " last. Will it last One thread says so. ",
  });
  // Nor are the marks of a list, over which a passage can run.
  expect(pagePassage(BODY, "says so.\nAnother does")?.prefix).not.toBe("");
  // The space before a citation is not drawn.
  expect(pageWords("In a decade [item:a1] [note:n1]. Then")).toBe("In a decade. Then");
  // Of the same words twice, the ones that were selected.
  const twice = "It lasts. [item:a1] So they say. [item:a2] It lasts. [item:a3] Or not.";
  expect(pagePassage(twice, "It lasts.")?.suffix).toBe(" So they say. It lasts. Or not.");
  expect(pagePassage(twice, "It lasts.", 23)?.suffix).toBe(" Or not.");
  // A passage longer than a comment takes is its beginning, still found in the page.
  const long = "A long sentence. ".repeat(200);
  expect(pagePassage(long, long)?.quote.length).toBeLessThanOrEqual(2000);
  expect(pageWords(long)).toContain(pagePassage(long, long)?.quote);
  // Words the page does not hold are still what was selected.
  expect(pagePassage(BODY, "zebra")).toEqual({ quote: "zebra", prefix: "", suffix: "" });
});
