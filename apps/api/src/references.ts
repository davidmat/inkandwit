/**
 * References cited in a highlighted passage (decision 43): the links inside the highlighted words,
 * and web addresses written out in them. A link beside the passage is no sign of interest, and on a
 * page dense with links it made every highlight a run (decision 1820). Offsets follow the text
 * model of packages/reader (src/text.ts), so a highlight's position finds its links.
 */

import { blockText, contentText, inlinesText } from "@library/reader/text";
import type { Block, Inline } from "@library/schema";
import { knownPages } from "./known-pages";
import { siteOf } from "./membership";
import { isPrimer } from "./specific";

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

/** Walks blocks as `contentText` joins them, recording links. */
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
        const end = offset + blockText(block).length;
        const spoken = end - contentText(block.transcript).length;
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
  const walk: Walk = { links: [] };
  walkBlocks(blocks, 0, walk);
  const found: Reference[] = [];
  if (position)
    for (const link of walk.links)
      if (link.start < position.end && link.end > position.start)
        found.push({ url: link.url, text: link.text });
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

/** Sites where a link to the same site is as good as a link to another: each page has its author. */
const SHARED_SITES = new Set([
  "arxiv.org",
  "github.com",
  "gitlab.com",
  "medium.com",
  "news.ycombinator.com",
  "twitter.com",
  "x.com",
  "youtube.com",
]);

/**
 * References worth suggesting in a highlight: not a primer, and not in the library or Acquisitions
 * yet. The pipeline asks this before waking the Librarian, so most highlights cost nothing.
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
  const site = siteOf(row.url);
  // A primer is never suggested (decision 462), and a link to the page's own site is its
  // navigation more often than a source, except where many people publish on one site.
  const worth = references.filter(
    (r) => !isPrimer(r.text, r.url) && (siteOf(r.url) !== site || SHARED_SITES.has(site ?? "")),
  );
  const known = await knownPages(
    db,
    userId,
    worth.map((r) => r.url),
  );
  return worth.filter((r) => !known.has(r.url));
}
