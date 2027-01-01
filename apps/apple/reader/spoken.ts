/**
 * What the phone's voice says of an item's text (decision 1433): a passage for each paragraph, with
 * where it stands in the text model, so that reading and listening share one place. What is not
 * words (code, a table, a formula) is passed with its name.
 */
import { blockText, inlinesText } from "@library/reader";
import type { Block, Inline } from "@library/schema";

export interface Passage {
  /** Where it stands in the text model, end exclusive. */
  start: number;
  end: number;
  words: string;
}

/** An address is not read letter by letter. */
const spokenWords = (text: string) =>
  text
    .replace(/https?:\/\/(?:www\.)?([^\s/]+)\S*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

const inlines = (content: Inline[] = []) =>
  spokenWords(inlinesText(content.map((part) => ("math" in part ? { text: " formula " } : part))));

const sentence = (words: string) => (/[.!?…:]["”’)]*$/.test(words) ? words : `${words}.`);

export function passages(blocks: Block[]): Passage[] {
  const said: Passage[] = [];
  walk(blocks, 0, said);
  return said.filter(({ words }) => /[\p{L}\p{N}]/u.test(words));
}

function walk(blocks: Block[], from: number, said: Passage[]): void {
  let at = from;
  for (const block of blocks) {
    const length = blockText(block).length;
    const words = wordsOf(block);
    if (words !== null) said.push({ start: at, end: at + length, words });
    else if (block.type === "quote") walk(block.blocks, at, said);
    else if (block.type === "list") {
      let inside = at;
      for (const item of block.items) {
        walk(item, inside, said);
        inside += item.map(blockText).join("\n").length + 1;
      }
    }
    at += length + 1;
  }
}

/** What is said of a block; null of one that holds others. */
function wordsOf(block: Block): string | null {
  switch (block.type) {
    case "paragraph":
    case "heading":
      return inlines(block.content);
    case "code":
      return "Code.";
    case "table":
      return "Table.";
    case "math":
      return "Formula.";
    case "image": {
      // Its caption, and what it shows in a model's words where the page itself does not say it.
      const shows = spokenWords(block.alt) || spokenWords(block.description ?? "");
      const parts = [inlines(block.caption), shows].filter(Boolean);
      const own = parts.filter((part, i) => parts.indexOf(part) === i);
      return own.length ? ["Figure.", ...own.map(sentence)].join(" ") : "";
    }
    case "video":
      return ["Video.", inlines(block.caption)].filter(Boolean).join(" ");
    case "audio":
      return ["Recording.", inlines(block.caption)].filter(Boolean).join(" ");
    case "quote":
    case "list":
      return null;
    default:
      return "";
  }
}
