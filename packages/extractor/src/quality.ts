import { type Block, inlineText } from "@library/schema";

/** Chinese, Japanese and Korean script, written without spaces between words. */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

/** Words in text; in CJK script, where words are not spaced, each character counts as one. */
export function countWords(text: string): number {
  let words = 0;
  for (const token of text.split(/\s+/)) {
    if (!token) continue;
    const cjk = token.match(CJK)?.length ?? 0;
    words += cjk ? cjk + (token.replace(CJK, "").length ? 1 : 0) : 1;
  }
  return words;
}

export function blockWords(blocks: Block[]): number {
  let words = 0;
  const count = (text: string) => {
    words += countWords(text);
  };
  const walk = (list: Block[]) => {
    for (const block of list) {
      if (block.type === "paragraph" || block.type === "heading") count(inlineText(block.content));
      else if (block.type === "code") count(block.text);
      else if (block.type === "math") count(block.latex);
      else if (block.type === "quote") walk(block.blocks);
      else if (block.type === "list") for (const item of block.items) walk(item);
      else if (block.type === "table")
        for (const row of block.rows) for (const cell of row.cells) count(inlineText(cell.content));
    }
  };
  walk(blocks);
  return words;
}

/** Elements whose text a page does not show. */
const UNSHOWN = /^(?:script|style|noscript|template|svg)$/i;

/** The text of a page's body, its pieces set apart by `between`. The page is left as it is. */
function pageText(document: Document, between: string): string {
  const pieces: string[] = [];
  const open: Node[] = document.body ? [document.body] : [];
  for (let node = open.pop(); node; node = open.pop()) {
    if (node.nodeType === 3) pieces.push(node.nodeValue ?? "");
    else if (node.nodeType === 1 && !UNSHOWN.test(node.nodeName))
      for (let child = node.lastChild; child; child = child.previousSibling) open.push(child);
  }
  return pieces.join(between);
}

export function pageWords(document: Document): number {
  return countWords(pageText(document, ""));
}

/** Words as they are compared: letters and digits alone, and each CJK character by itself. */
const plainWords = (text: string) =>
  text
    .toLowerCase()
    .replace(CJK, " $& ")
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/** Every three words in a row. */
const runs = (words: string[]) =>
  words.slice(2).map((word, at) => `${words[at]} ${words[at + 1]} ${word}`);

/** An answer with less than this share of its word runs on the page is not the page's text. */
const MIN_FOUND = 0.6;

/**
 * Whether what a model made of a page is the page's own text: most of its runs of three words
 * are on the page. An apology, a summary or a translation is not.
 */
export function isOnPage(blocks: Block[], document: Document): boolean {
  const said = runs(plainWords(blocks.map(textOf).join(" ")));
  const shown = new Set(runs(plainWords(pageText(document, " "))));
  return said.length > 0 && said.filter((run) => shown.has(run)).length >= said.length * MIN_FOUND;
}

/** All of a block's words. */
function textOf(block: Block): string {
  switch (block.type) {
    case "paragraph":
    case "heading":
      return inlineText(block.content);
    case "code":
      return block.text;
    case "quote":
      return block.blocks.map(textOf).join(" ");
    case "list":
      return block.items.flatMap((item) => item.map(textOf)).join(" ");
    case "table":
      return block.rows
        .flatMap((row) => row.cells.map((cell) => inlineText(cell.content)))
        .join(" ");
    default:
      return "";
  }
}

/** Minimum words for a result not to be thin. */
export const MIN_WORDS = 40;
/** A result holding less than this share of the page's words is thin. */
export const MIN_SHARE = 0.15;

/**
 * Quality of an extraction between 0 and 1, from how much of the page's text it kept.
 * A result is thin, and the next stage runs, when it has fewer than 40 words or less than 15%
 * of the page's words.
 */
export function assessQuality(blocks: Block[], words: number): { score: number; thin: boolean } {
  const kept = blockWords(blocks);
  const share = words ? kept / words : 0;
  const thin = kept < MIN_WORDS || share < MIN_SHARE;
  const score = Math.min(1, kept / Math.max(MIN_WORDS, words * 0.5));
  return { score: Math.round(score * 100) / 100, thin };
}
