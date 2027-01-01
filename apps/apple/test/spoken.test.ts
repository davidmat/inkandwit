import { contentText } from "@library/reader";
import type { Block } from "@library/schema";
import { expect, it } from "vitest";
import { passages } from "../reader/spoken.ts";

const paragraph = (text: string): Block => ({ type: "paragraph", content: [{ text }] });

const blocks: Block[] = [
  { type: "heading", level: 2, content: [{ text: "Trees" }] },
  {
    type: "paragraph",
    content: [
      { text: "With " },
      { math: "x^2" },
      { text: " of them, see https://www.example.com/a?b=c" },
    ],
  },
  { type: "code", language: "ts", text: "const a = 1;\nconst b = 2;" },
  {
    type: "image",
    src: "https://a.example/1.png",
    alt: "",
    caption: [{ text: "A tree" }],
    description: "An oak in a field.",
  },
  { type: "image", src: "https://a.example/2.png", alt: "" },
  {
    type: "list",
    ordered: false,
    items: [[paragraph("One")], [paragraph("Two"), paragraph("More")]],
  },
  { type: "quote", blocks: [paragraph("Said"), paragraph("Twice")] },
  {
    type: "table",
    rows: [
      {
        cells: [
          { header: false, content: [{ text: "1" }] },
          { header: false, content: [{ text: "2" }] },
        ],
      },
    ],
  },
  paragraph("* * *"),
  { type: "math", latex: "e = mc^2" },
  paragraph("The end"),
];

it("says each paragraph, and passes what is not words with its name", () => {
  expect(passages(blocks).map(({ words }) => words)).toEqual([
    "Trees",
    "With formula of them, see example.com",
    "Code.",
    "Figure. A tree. An oak in a field.",
    "One",
    "Two",
    "More",
    "Said",
    "Twice",
    "Table.",
    "Formula.",
    "The end",
  ]);
});

it("knows where each stands in the text that highlights and the place count in", () => {
  const text = contentText(blocks);
  const at = (words: string) => {
    const found = passages(blocks).find((passage) => passage.words === words);
    return text.slice(found?.start, found?.end);
  };
  for (const words of ["Trees", "One", "Two", "More", "Said", "Twice", "The end"])
    expect(at(words)).toBe(words);
  expect(at("Code.")).toBe("const a = 1;\nconst b = 2;");
  expect(at("Table.")).toBe("1\t2");
  expect(at("Formula.")).toBe("e = mc^2");
});
