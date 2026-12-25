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
  // Words the page does not hold are still what was selected.
  expect(pagePassage(BODY, "zebra")).toEqual({ quote: "zebra", prefix: "", suffix: "" });
});
