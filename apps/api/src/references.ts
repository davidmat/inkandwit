/**
 * References cited in a highlighted passage (decision 43): the links inside the passage, or, when
 * it has none, inside the block it sits in, plus web addresses written out in the quote. Offsets
 * follow the text model of packages/reader (src/text.ts), so a highlight's position finds its links.
 */

import { blockText, contentText, inlinesText } from "@library/reader/text";
import type { Block, Inline } from "@library/schema";

export interface Reference {
  url: string;
  /** The linked words, or the address itself. */
  text: string;
}

interface Span {
  start: number;
  end: number;
  url: string;
  text: string;
}

interface Walk {
  links: Span[];
  blocks: { start: number; end: number }[];
}

function inlineLinks(content: Inline[], start: number, walk: Walk): void {
  let offset = start;
  for (const part of content) {
    const text = "math" in part ? part.math : part.text;
    if (!("math" in part) && part.href)
      walk.links.push({ start: offset, end: offset + text.length, url: part.href, text });
    offset += text.length;
  }
}

/** Walks blocks as `contentText` joins them, recording links and leaf block ranges. */
function walkBlocks(blocks: Block[], start: number, walk: Walk): number {
  let offset = start;
  blocks.forEach((block, index) => {
    if (index > 0) offset += 1; // "\n" between blocks
    const blockStart = offset;
    switch (block.type) {
      case "paragraph":
      case "heading":
        inlineLinks(block.content, offset, walk);
        break;
      case "image":
        if (block.caption) inlineLinks(block.caption, offset, walk);
        break;
      case "video":
      case "audio": {
        if (block.caption) inlineLinks(block.caption, offset, walk);
        if (!block.transcript) break;
        // What is said is text of its own: a highlight there is not about the caption's links.
        const end = offset + blockText(block).length;
        const spoken = end - contentText(block.transcript).length;
        if (spoken > offset) walk.blocks.push({ start: offset, end: spoken - 1 });
        walkBlocks(block.transcript, spoken, walk);
        offset = end;
        return;
      }
      case "list": {
        let itemOffset = offset;
        block.items.forEach((item, i) => {
          if (i > 0) itemOffset += 1;
          itemOffset = walkBlocks(item, itemOffset, walk);
        });
        break;
      }
      case "quote":
        walkBlocks(block.blocks, offset, walk);
        break;
      case "table": {
        let cellOffset = offset;
        block.rows.forEach((row, r) => {
          if (r > 0) cellOffset += 1;
          row.cells.forEach((cell, c) => {
            if (c > 0) cellOffset += 1;
            inlineLinks(cell.content, cellOffset, walk);
            cellOffset += inlinesText(cell.content).length;
          });
        });
        break;
      }
      default:
        break;
    }
    offset = blockStart + blockText(block).length;
    if (block.type !== "list" && block.type !== "quote")
      walk.blocks.push({ start: blockStart, end: offset });
  });
  return offset;
}

const URL_IN_TEXT = /\bhttps?:\/\/[^\s<>()"'\]]+[^\s<>()"'\].,;:!?]/g;

/** Web addresses cited in a passage of `blocks` (`position` in the text model; null when lost). */
export function referencesIn(
  blocks: Block[],
  position: { start: number; end: number } | null,
  quote: string,
  pageUrl: string,
): Reference[] {
  const walk: Walk = { links: [], blocks: [] };
  walkBlocks(blocks, 0, walk);
  const found: Reference[] = [];
  if (position) {
    const overlaps = (s: { start: number; end: number }) =>
      s.start < position.end && s.end > position.start;
    let links = walk.links.filter(overlaps);
    if (!links.length) {
      const around = walk.blocks.filter(overlaps);
      links = walk.links.filter((l) => around.some((b) => l.start >= b.start && l.end <= b.end));
    }
    for (const link of links) found.push({ url: link.url, text: link.text });
  }
  for (const match of quote.matchAll(URL_IN_TEXT)) found.push({ url: match[0], text: match[0] });

  const seen = new Set<string>();
  const page = safeUrl(pageUrl);
  return found.flatMap((ref) => {
    const url = safeUrl(ref.url, pageUrl);
    if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return [];
    // A link to another part of the same page is not a reference.
    if (page && url.origin === page.origin && url.pathname === page.pathname) return [];
    url.hash = "";
    if (seen.has(url.href)) return [];
    seen.add(url.href);
    return [{ url: url.href, text: ref.text.trim() || url.href }];
  });
}

function safeUrl(value: string, base?: string): URL | null {
  try {
    return new URL(value, base);
  } catch {
    return null;
  }
}

/**
 * References in a highlight that are not in the library or Acquisitions yet. The pipeline asks
 * this before waking the Librarian, so most highlights cost nothing.
 */
export async function freshReferences(
  db: D1Database,
  userId: string,
  highlightId: string,
): Promise<Reference[]> {
  const row = await db
    .prepare(
      `SELECT h.quote, h.start_offset, h.end_offset, i.url, i.do_not_process, c.blocks
       FROM highlights h JOIN items i ON i.id = h.item_id JOIN contents c ON c.item_id = h.item_id
       WHERE h.user_id = ? AND h.id = ? AND h.deleted_at IS NULL`,
    )
    .bind(userId, highlightId)
    .first<{
      quote: string;
      start_offset: number | null;
      end_offset: number | null;
      url: string;
      do_not_process: number;
      blocks: string;
    }>();
  if (!row || row.do_not_process) return [];
  const position =
    row.start_offset !== null && row.end_offset !== null
      ? { start: row.start_offset, end: row.end_offset }
      : null;
  const references = referencesIn(JSON.parse(row.blocks) as Block[], position, row.quote, row.url);
  if (!references.length) return [];
  const { results } = await db
    .prepare(
      "SELECT url FROM items WHERE user_id = ? AND deleted_at IS NULL UNION SELECT url FROM acquisitions WHERE user_id = ? AND state != 'withdrawn'",
    )
    .bind(userId, userId)
    .all<{ url: string }>();
  const known = new Set(results.map((r) => r.url));
  return references.filter((r) => !known.has(r.url));
}
