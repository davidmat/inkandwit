/**
 * The text model of canonical content, and anchoring highlights to it. DOM-free, so the API
 * Worker uses the same code to re-anchor highlights when content is regenerated.
 *
 * The text model is the content as one string. Positions in it are what highlights and reading
 * progress store. Rules (the renderer in render.ts produces exactly this text, in order):
 * - inline text as written, inline math as its LaTeX source;
 * - a code block's text exactly, a math block's LaTeX, the caption of an image, a video or a
 *   recording (one without a caption adds nothing); an embed adds nothing;
 * - the description of an image is not in it (decision 1065; `describedText` is the text with it);
 * - the transcript of a video or a recording after its caption, as blocks of their own: "\n"
 *   between the two where there is a caption (decision 1049);
 * - "\n" between blocks, between list items and between the blocks inside a list item or quote;
 * - "\t" between table cells and "\n" between table rows.
 */
import type { Block, Inline, TimeRange } from "@library/schema";
import { inlineText } from "@library/schema/inline";
import search from "approx-string-match";

export { formatTime } from "./time";

export function inlinesText(content: Inline[]): string {
  return inlineText(content);
}

export function blockText(block: Block): string {
  switch (block.type) {
    case "paragraph":
    case "heading":
      return inlinesText(block.content);
    case "code":
      return block.text;
    case "math":
      return block.latex;
    case "image":
      return block.caption ? inlinesText(block.caption) : "";
    case "video":
    case "audio": {
      const caption = block.caption ? inlinesText(block.caption) : "";
      const transcript = contentText(block.transcript ?? []);
      return caption && transcript ? `${caption}\n${transcript}` : caption || transcript;
    }
    case "list":
      return block.items.map((item) => contentText(item)).join("\n");
    case "quote":
      return contentText(block.blocks);
    case "table":
      return block.rows
        .map((row) => row.cells.map((cell) => inlinesText(cell.content)).join("\t"))
        .join("\n");
    default:
      // An embed adds no text, nor does a kind of block this version does not know.
      return "";
  }
}

/** The text model of a list of blocks. */
export function contentText(blocks: Block[]): string {
  return blocks.map(blockText).join("\n");
}

/** The blocks with each picture's description written after its caption, as words of the text. */
function spelledOut(blocks: Block[]): Block[] {
  return blocks.map((block): Block => {
    if (block.type === "quote") return { ...block, blocks: spelledOut(block.blocks) };
    if (block.type === "list") return { ...block, items: block.items.map(spelledOut) };
    if (block.type !== "image" || !block.description) return block;
    const caption = block.caption ?? [];
    const text = `${inlinesText(caption) ? "\n" : ""}[Picture: ${block.description}]`;
    return { ...block, caption: [...caption, { text }] };
  });
}

/**
 * The content as search, the summary, the Librarian and an assistant read it: the text model, with
 * what each described picture shows in square brackets after its caption (decision 1065). Positions
 * in it are not positions in the text model, so nothing is anchored to it.
 */
export function describedText(blocks: Block[]): string {
  return contentText(spelledOut(blocks));
}

/** A span of the text model, end exclusive. */
export interface Position {
  start: number;
  end: number;
}

/** What a highlight stores to find its passage again: the quote, its context and its position. */
export interface Selector {
  quote: string;
  prefix: string;
  suffix: string;
  position: Position | null;
}

/**
 * An offset moved off the middle of a surrogate pair (an emoji, a math letter), one code unit
 * forward or back, so a slice never keeps half a character (stored, it becomes U+FFFD).
 */
export function snapToCharacter(text: string, offset: number, direction: 1 | -1): number {
  const low = text.charCodeAt(offset);
  const high = text.charCodeAt(offset - 1);
  const inside = low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff;
  return inside ? offset + direction : offset;
}

/** Characters of context stored on each side of a quote. */
export const CONTEXT_LENGTH = 32;

/** The selector for a span of the text model. */
export function describe(text: string, position: Position): Selector {
  return {
    quote: text.slice(position.start, position.end),
    prefix: text.slice(
      snapToCharacter(text, Math.max(0, position.start - CONTEXT_LENGTH), 1),
      position.start,
    ),
    suffix: text.slice(
      position.end,
      snapToCharacter(text, Math.min(text.length, position.end + CONTEXT_LENGTH), -1),
    ),
    position: { start: position.start, end: position.end },
  };
}

function commonSuffixLength(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

function commonPrefixLength(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

/** 0 to 2: how much of the stored prefix and suffix surround this span. */
function contextScore(text: string, selector: Selector, start: number, end: number): number {
  const { prefix, suffix } = selector;
  const before = text.slice(Math.max(0, start - prefix.length), start);
  const after = text.slice(end, end + suffix.length);
  const p = prefix.length ? commonSuffixLength(before, prefix) / prefix.length : 1;
  const s = suffix.length ? commonPrefixLength(after, suffix) / suffix.length : 1;
  return p + s;
}

/** 0 to 1: how close a span is to where the highlight used to be. */
function positionScore(text: string, selector: Selector, start: number): number {
  if (!selector.position) return 0;
  return 1 - Math.min(1, Math.abs(start - selector.position.start) / Math.max(1, text.length));
}

interface Candidate extends Position {
  errors: number;
}

// Weights as in the W3C Web Annotation "quote and context" approach: the quote matters most,
// then its context, and the old position only breaks ties.
function score(text: string, selector: Selector, candidate: Candidate): number {
  const quoteScore = 1 - candidate.errors / Math.max(1, selector.quote.length);
  return (
    50 * quoteScore +
    20 * contextScore(text, selector, candidate.start, candidate.end) +
    2 * positionScore(text, selector, candidate.start)
  );
}

function best(text: string, selector: Selector, candidates: Candidate[]): Candidate | null {
  let top: Candidate | null = null;
  let topScore = Number.NEGATIVE_INFINITY;
  for (const candidate of candidates) {
    const value = score(text, selector, candidate);
    if (value > topScore) {
      top = candidate;
      topScore = value;
    }
  }
  return top;
}

/** Fuzzy matches may differ from the quote in at most this share of its characters. */
export const MAX_ERROR_RATE = 0.25;
/** Fuzzy matches of quotes shorter than this need their full context to be accepted. */
const SHORT_QUOTE = 16;

/**
 * The most work a fuzzy search may do, in text characters times 32-character words of the quote.
 * The matcher is bit-parallel, about 4 ms per million in Node, so the budget keeps one search to
 * about 0.2 seconds on the main thread. A book of a million characters with a quote of 1,600
 * characters fits. Beyond it only the stretch of text around the passage's old position that fits
 * the budget is searched, and a passage not found there counts as lost rather than freezing the
 * reader (#252). Exported for its test.
 */
export const FUZZY_BUDGET = 50_000_000;

/**
 * Finds a selector's passage in a text model: at its old position if the quote and context are
 * still there, else the best exact occurrence of the quote, else the best approximate one.
 * Returns null when the passage is gone.
 */
export function anchor(text: string, selector: Selector): Position | null {
  const { quote, position } = selector;
  if (!quote) return null;

  if (
    position &&
    text.slice(position.start, position.end) === quote &&
    contextScore(text, selector, position.start, position.end) === 2
  )
    return { start: position.start, end: position.end };

  const exact: Candidate[] = [];
  for (let at = text.indexOf(quote); at !== -1; at = text.indexOf(quote, at + 1))
    exact.push({ start: at, end: at + quote.length, errors: 0 });
  const exactBest = best(text, selector, exact);
  if (exactBest) return { start: exactBest.start, end: exactBest.end };

  const maxErrors = Math.floor(quote.length * MAX_ERROR_RATE);
  if (maxErrors === 0) return null;
  // Past the budget, only the stretch around the passage's old place is searched, as much of it
  // as the budget allows: a passage that moved a little is still found, one that moved far is not.
  const room = Math.floor(FUZZY_BUDGET / Math.ceil(quote.length / 32));
  let from = 0;
  let to = text.length;
  if (text.length > room) {
    if (!position || room < quote.length * 2) return null;
    const middle = Math.floor((position.start + position.end) / 2);
    from = Math.max(0, Math.min(text.length - room, middle - Math.floor(room / 2)));
    to = from + room;
  }
  const fuzzy = search(text.slice(from, to), quote, maxErrors)
    .map((match) => ({ ...match, start: match.start + from, end: match.end + from }))
    .filter(
      (match) =>
        quote.length >= SHORT_QUOTE || contextScore(text, selector, match.start, match.end) === 2,
    );
  const fuzzyBest = best(text, selector, fuzzy);
  return fuzzyBest ? { start: fuzzyBest.start, end: fuzzyBest.end } : null;
}

/**
 * Re-anchors a selector to a new text model. Returns the selector for where the passage is now
 * (quote and context taken from the new text), or one with a null position when it is gone.
 */
export function reanchor(text: string, selector: Selector): Selector {
  const found = anchor(text, selector);
  return found ? describe(text, found) : { ...selector, position: null };
}

/** A string with its whitespace removed, and where each remaining character came from. */
export interface Squeezed {
  text: string;
  /** `at[i]` is the index in the original string of `text[i]`. */
  at: number[];
}

const WHITESPACE = /\s/;

/** Removes every whitespace character, remembering where the others were. */
export function squeeze(text: string): Squeezed {
  let out = "";
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string;
    if (WHITESPACE.test(char)) continue;
    out += char;
    at.push(i);
  }
  return { text: out, at };
}

/**
 * Finds a selector's passage while ignoring whitespace. A selection on a live web page and the
 * same passage in the text model differ in whitespace (the page's own line breaks and spacing
 * between elements against the model's "\n" between blocks), never in the other characters.
 * `text` may be given already squeezed when many selectors are found in one text.
 */
export function anchorIgnoringWhitespace(
  text: string | Squeezed,
  selector: Selector,
): Position | null {
  const squeezed = typeof text === "string" ? squeeze(text) : text;
  const found = anchor(squeezed.text, {
    quote: squeeze(selector.quote).text,
    prefix: squeeze(selector.prefix).text,
    suffix: squeeze(selector.suffix).text,
    position: null,
  });
  if (!found) return null;
  const start = squeezed.at[found.start];
  const last = squeezed.at[found.end - 1];
  return start === undefined || last === undefined ? null : { start, end: last + 1 };
}

/**
 * The part of the media a span of a transcript is spoken in: from the transcript passages
 * (paragraphs with a time) it overlaps, interpolating by characters inside a passage. Null when
 * the span touches no timed passage. The passages are the item's own, or those of a video or a
 * recording in its body: a span over two transcripts takes the first one's time.
 */
export function timeAt(blocks: Block[], position: Position): TimeRange | null {
  const spoken = timeIn(blocks, position, 0);
  if (!spoken) return null;
  const round = (n: number) => Math.round(n * 10) / 10;
  return { start: round(spoken.start), end: round(Math.max(spoken.start, spoken.end)) };
}

/** `timeAt` for blocks whose text begins at `from`, not rounded. */
function timeIn(blocks: Block[], position: Position, from: number): TimeRange | null {
  let offset = from;
  /** Set by this list's own passages, which are one transcript. */
  let own = null as TimeRange | null;
  for (const [i, block] of blocks.entries()) {
    if (i > 0) offset += 1;
    const length = blockText(block).length;
    const start = offset;
    offset += length;
    if (position.end <= start || position.start >= start + length) continue;
    if (block.type === "paragraph") {
      const { time } = block;
      if (!time) continue;
      const at = (o: number) =>
        time.start +
        (length
          ? ((time.end - time.start) * Math.min(length, Math.max(0, o - start))) / length
          : 0);
      own = { start: own?.start ?? at(position.start), end: at(position.end) };
      continue;
    }
    const inside = own ? null : timeInside(block, position, start);
    if (inside) return inside;
  }
  return own;
}

/** The time of a span inside a block that holds other blocks. */
function timeInside(block: Block, position: Position, from: number): TimeRange | null {
  if (block.type === "quote") return timeIn(block.blocks, position, from);
  if ((block.type === "video" || block.type === "audio") && block.transcript) {
    const before = blockText(block).length - contentText(block.transcript).length;
    return timeIn(block.transcript, position, from + before);
  }
  if (block.type !== "list") return null;
  let offset = from;
  for (const item of block.items) {
    const found = timeIn(item, position, offset);
    if (found) return found;
    offset += contentText(item).length + 1;
  }
  return null;
}
