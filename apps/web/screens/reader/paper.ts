/**
 * The demo library's PDF: two pages of a paper in two columns, written here in words of our own, so
 * no file is kept in the repository. The file, the text and the layout the API would answer with are
 * made from the same lines.
 */
import { rectsFor } from "@library/reader/layout";
import type { Block, Highlight, Note, PdfLayout } from "@library/schema";
import {
  helveticaWidth,
  makePdf,
  type PdfText,
} from "../../../../packages/extractor/test/make-pdf.ts";
import { HOUR, NOW, p } from "../make.ts";

const WIDTH = 612;
const HEIGHT = 792;
const MARGIN = 54;
const GAP = 20;
const COLUMN = (WIDTH - 2 * MARGIN - GAP) / 2;

/** Breaks words into lines that fit a width. */
function wrap(text: string, size: number, width: number): string[] {
  const lines = [""];
  for (const word of text.split(" ")) {
    const line = lines.at(-1) as string;
    const longer = line ? `${line} ${word}` : word;
    if (helveticaWidth(longer, size) <= width) lines[lines.length - 1] = longer;
    else lines.push(word);
  }
  return lines;
}

/** Sets paragraphs in two columns from `top` on; a short one in large type is a heading. */
function columns(top: number, left: string[], right: string[]): PdfText[] {
  return [left, right].flatMap((paragraphs, column) => {
    let y = top;
    return paragraphs.flatMap((text) => {
      const size = text.length < 40 ? 12 : 9.5;
      const lines = wrap(text, size, COLUMN).map((line) => {
        y += size * 1.35;
        return { text: line, x: MARGIN + column * (COLUMN + GAP), y, size };
      });
      y += 8;
      return lines;
    });
  });
}

const PAGES: { texts: PdfText[] }[] = [
  {
    texts: [
      { text: "Attention is all you need", x: 168, y: 96, size: 24 },
      { text: "A reading copy for the demo library", x: 205, y: 120, size: 11 },
      ...columns(
        150,
        [
          "1  The idea",
          "Models that read a sentence word by word carry what they have seen in one state, and the state has to be passed along. The longer the sentence, the more has to survive the trip, and the less can be done at the same time.",
          "Attention drops the trip. Every word looks at every other word at once and decides how much each of them matters to it. Nothing has to be carried, so distance costs nothing, and the work for all words can be done side by side.",
          "2  How a word looks",
          "Each word is given three short lists of numbers: what it asks for, what it offers, and what it says when it is asked. A question is held against every offer, the fit becomes a weight, and the answer is the weighted sum of what the others say.",
        ],
        [
          "3  Many looks at once",
          "One look finds one kind of relation. Several run beside each other, each with its own lists, so that one may follow the verb while another finds what a pronoun stands for. Their answers are put together and mixed.",
          "Since no order is built in, the place of a word is added to it as a pattern of waves, which lets the model tell near from far.",
          "4  What it changed",
          "Training that took weeks took days, and the same design turned out to fit far more than translation. Most large language models of today are this design, made wider and deeper.",
          "The price is that every word is held against every other, so a text twice as long costs four times the work. Much of what was written since is about that price.",
        ],
      ),
    ],
  },
  {
    texts: columns(
      60,
      [
        "5  What to remember",
        "The paper is short because the idea is. What made it matter is how well it used the machines of its day: work that can be done side by side fills a processor, and work that has to wait does not.",
      ],
      [
        "6  Further reading",
        "Later work looks at which words can be skipped, how long texts can be kept in memory, and whether something other than attention does the same for less.",
      ],
    ),
  },
];

export const PAPER_FILE = makePdf(PAGES, { title: "Attention is all you need" });

const lines = PAGES.flatMap(({ texts }) => texts.map(({ text }) => text));
export const PAPER: Block[] = lines.map(p);
const text = lines.join("\n");

let offset = 0;
export const PAPER_LAYOUT: PdfLayout = {
  pages: PAGES.map(({ texts }) => ({
    width: WIDTH,
    height: HEIGHT,
    spans: texts.map((line) => {
      const o = offset;
      offset += line.text.length + 1;
      return {
        o,
        l: line.text.length,
        x: line.x / WIDTH,
        y: (line.y - line.size * 0.8) / HEIGHT,
        w: helveticaWidth(line.text, line.size) / WIDTH,
        h: line.size / HEIGHT,
      };
    }),
  })),
};

const highlight = (id: string, from: string, to: string): Highlight => {
  const start = text.indexOf(from);
  const end = text.indexOf(to, start) + to.length;
  return {
    id,
    itemId: "p1",
    kind: "text",
    capture: null,
    quote: text.slice(start, end),
    prefix: "",
    suffix: "",
    position: { start, end },
    time: null,
    rects: rectsFor(PAPER_LAYOUT, { start, end }),
    createdAt: NOW - HOUR,
    updatedAt: NOW - HOUR,
  };
};

/** One highlight alone, and one with a note. */
export const PAPER_HIGHLIGHTS = [
  highlight("ph1", "Attention drops", "trip."),
  highlight("ph2", "Since no order", "waves,"),
];
export const PAPER_NOTES: Note[] = [
  {
    id: "pn1",
    itemId: "p1",
    targetType: "highlight",
    targetId: "ph2",
    body: "Compare with the rotary kind.",
    createdAt: NOW - HOUR,
    updatedAt: NOW - HOUR,
  },
];
