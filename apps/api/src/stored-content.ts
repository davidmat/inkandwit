/**
 * What of an item's text is kept, and what the reader says is missing (decisions 1882 and 1884).
 * The whole text is one value of a row, and a row holds two megabytes, in the database and in a
 * member's store. So a longer one keeps its beginning, and says so.
 */
import type { Block, Inline, ItemType } from "@library/schema";

/** Most bytes of a text's blocks, as JSON. The rest of the row's 2,000,000 is for its trace. */
export const MAX_CONTENT_BYTES = 1_800_000;

const encoder = new TextEncoder();

/** The size of a value as it is stored. */
export const storedBytes = (value: unknown): number =>
  encoder.encode(JSON.stringify(value)).byteLength;

/** The start of a text that takes at most `room` bytes inside a JSON string. */
function startOf(text: string, room: number): string {
  let low = 0;
  let high = Math.min(text.length, Math.max(0, room));
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (storedBytes(text.slice(0, middle)) <= room) low = middle;
    else high = middle - 1;
  }
  // Never half of a character that takes two.
  return text.slice(0, low).replace(/[\ud800-\udbff]$/, "");
}

/** As much of a block as `room` holds, or null where nothing of it can stand by itself. */
function startOfBlock(block: Block, room: number): Block | null {
  if (block.type === "code") {
    const text = startOf(block.text, room - storedBytes({ ...block, text: "" }));
    return text ? { ...block, text } : null;
  }
  if (block.type === "paragraph") {
    let left = room - storedBytes({ ...block, content: [] });
    const content: Inline[] = [];
    for (const inline of block.content) {
      const size = storedBytes(inline) + 1;
      if (size <= left) {
        content.push(inline);
        left -= size;
        continue;
      }
      if ("text" in inline) {
        const text = startOf(inline.text, left - storedBytes({ ...inline, text: "" }) - 1);
        if (text) content.push({ ...inline, text });
      }
      break;
    }
    return content.length ? { ...block, content } : null;
  }
  if (block.type === "quote") {
    const blocks = fitBlocks(block.blocks, room - storedBytes({ ...block, blocks: [] })).blocks;
    return blocks.length ? { ...block, blocks } : null;
  }
  if (block.type === "list") {
    let left = room - storedBytes({ ...block, items: [] });
    const items: Block[][] = [];
    for (const item of block.items) {
      left -= storedBytes(item) + 1;
      if (left < 0) break;
      items.push(item);
    }
    return items.length ? { ...block, items } : null;
  }
  return null;
}

/** The blocks that fit in `room` bytes, from the beginning, and whether anything was left out. */
export function fitBlocks(
  blocks: Block[],
  room = MAX_CONTENT_BYTES,
): { blocks: Block[]; cut: boolean } {
  // Three bytes is the most one unit of a string takes: most texts need no closer look.
  if (JSON.stringify(blocks).length * 3 <= room) return { blocks, cut: false };
  const kept: Block[] = [];
  let left = room - 2;
  for (const block of blocks) {
    const size = storedBytes(block) + 1;
    if (size > left) {
      const start = startOfBlock(block, left - 1);
      return { blocks: start ? [...kept, start] : kept, cut: true };
    }
    kept.push(block);
    left -= size;
  }
  return { blocks: kept, cut: false };
}

const range = (from: number, to: number) =>
  from === to
    ? `Page ${from.toLocaleString("en")}`
    : `Pages ${from.toLocaleString("en")} to ${to.toLocaleString("en")}`;

/**
 * What the item's text lacks of its file, as one line the reader shows; null where it is whole.
 * `trace` is what the extraction left of itself.
 */
export function whatIsMissing(
  type: ItemType,
  blocks: Block[],
  trace: Record<string, unknown> | null,
): string | null {
  const number = (name: string) => {
    const value = trace?.[name];
    return typeof value === "number" ? value : 0;
  };
  if (type === "pdf" && !blocks.length)
    return "This PDF is pictures of pages: its words cannot be searched or highlighted. Capture a region to keep a passage.";
  if (type === "epub" && !blocks.length) return "No words could be read from this book.";
  const pages = number("pages");
  const said: string[] = [];
  if (type === "pdf" && pages && number("pageCount") > pages)
    said.push(
      `${range(pages + 1, number("pageCount"))} of this PDF ${number("pageCount") === pages + 1 ? "was" : "were"} left out: it is too long.`,
    );
  // None at all may have been read whole: the trace names a number only where some were not.
  const read = typeof trace?.pagesRead === "number" ? trace.pagesRead : pages;
  if (type === "pdf" && read < pages)
    said.push(
      `The words of ${range(read + 1, pages).replace("P", "p")} cannot be searched or highlighted: this PDF holds more than the Library reads.`,
    );
  const chapters = number("chaptersLeftOut");
  if (chapters)
    said.push(
      chapters === 1
        ? "One chapter of this book could not be read and was left out."
        : `${chapters.toLocaleString("en")} chapters of this book could not be read and were left out.`,
    );
  const pictures = number("picturesLeftOut");
  if (pictures)
    said.push(
      pictures === 1
        ? "One picture of this page could not be kept and was left out."
        : `${pictures.toLocaleString("en")} pictures of this page could not be kept and were left out.`,
    );
  if (trace?.cut === true || (type !== "pdf" && trace?.truncated === true))
    said.push("This text is longer than the Library keeps: its end was left out.");
  return said.join(" ") || null;
}
