/** Reading the citations, and what came from outside the library, out of the Librarian's answer. */
import type { Citation, LibrarianAnswer, OutsideSource } from "@library/schema";

const MARK = /\[(item|highlight|page):([A-Za-z0-9-]+)\]/g;

/**
 * Where an answer's part from outside the library begins: a line that starts with these words
 * (decision 268). Everything after it is the Librarian's own knowledge or what it found on the
 * web, shown labelled and never written to an Encyclopedia page.
 */
export const OUTSIDE_MARK = "Outside the library:";
const OUTSIDE = /^\s*(?:\*\*|#+\s*)?outside the library:?(?:\*\*)?:?\s*/im;

/** An answer split into the part from the library and the part from outside it. */
export function splitOutside(text: string): { library: string; outside: string | null } {
  const match = OUTSIDE.exec(text);
  if (!match) return { library: text.trim(), outside: null };
  const outside = text.slice(match.index + match[0].length).trim();
  return { library: text.slice(0, match.index).trim(), outside: outside || null };
}

/** A web page's address, as Chat may link one. */
const WEB = /^https?:\/\//i;

/**
 * The part from outside the library with the pages it refers to, out of those its run's web
 * searches returned (decision 1817). The model names one by its number in the results, [3], or by
 * its address; what is named is numbered again from 1 in the order it first comes up. An address
 * the searches did not return is no source, and a number that names nothing stays as it is.
 */
export function withOutsideSources(
  text: string | null,
  found: OutsideSource[],
): { text: string | null; sources: OutsideSource[] } {
  const pages = found.filter((page) => WEB.test(page.url));
  if (!text || !pages.length) return { text, sources: [] };
  const sources: OutsideSource[] = [];
  const number = (page: OutsideSource): string => {
    if (!sources.includes(page)) sources.push(page);
    return `[${sources.indexOf(page) + 1}]`;
  };
  const addresses = pages
    .toSorted((a, b) => b.url.length - a.url.length)
    .map((page) => page.url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  // An address at its full length only: the front page of a site is not each of its pages.
  const address = `(?:${addresses.join("|")})(?![\\w/?#&=%-])`;
  const at = (url: string) => pages.find((page) => page.url === url);
  const numbered = text
    // A link written out, which keeps its words: [its words](address).
    .replace(new RegExp(`\\[([^\\]\\n]+)\\]\\((${address})\\)`, "g"), "$1 $2")
    .replace(new RegExp(`\\[(\\d{1,3})\\](?!\\()|${address}`, "g"), (mark, digits?: string) => {
      // A number is its place among everything the searches returned, as the model was shown it.
      const page = digits ? found[Number(digits) - 1] : at(mark);
      return page && pages.includes(page) ? number(page) : mark;
    });
  return { text: numbered, sources };
}

/**
 * The answer with the items, highlights and pages it cites. A mark that names nothing in the
 * owner's library is dropped from the text, so an answer never cites what does not exist. The part
 * from outside the library cites nothing in it: its marks are dropped.
 */
export async function withCitations(
  db: D1Database,
  userId: string,
  text: string,
): Promise<LibrarianAnswer> {
  const { library, outside } = splitOutside(text);
  const citations: Citation[] = [];
  const valid = new Set<string>();
  for (const [, type, id] of library.matchAll(MARK)) {
    const key = `${type}:${id}`;
    if (valid.has(key) || !type || !id) continue;
    if (type === "item") {
      const item = await db
        .prepare(
          "SELECT id, title, url FROM items WHERE user_id = ? AND id = ? AND deleted_at IS NULL",
        )
        .bind(userId, id)
        .first<{ id: string; title: string | null; url: string }>();
      if (!item) continue;
      citations.push({ type: "item", id, itemId: id, title: item.title ?? item.url, quote: null });
    } else if (type === "highlight") {
      const highlight = await db
        .prepare(
          `SELECT h.id, h.item_id, h.quote, i.title, i.url FROM highlights h JOIN items i ON i.id = h.item_id
           WHERE h.user_id = ? AND h.id = ? AND h.deleted_at IS NULL AND i.deleted_at IS NULL`,
        )
        .bind(userId, id)
        .first<{ id: string; item_id: string; quote: string; title: string | null; url: string }>();
      if (!highlight) continue;
      citations.push({
        type: "highlight",
        id,
        itemId: highlight.item_id,
        title: highlight.title ?? highlight.url,
        quote: highlight.quote,
      });
    } else {
      const page = await db
        .prepare(
          "SELECT id, title FROM pages WHERE user_id = ? AND id = ? AND deleted_at IS NULL AND status <> 'retired'",
        )
        .bind(userId, id)
        .first<{ id: string; title: string }>();
      if (!page) continue;
      citations.push({ type: "page", id, itemId: null, title: page.title, quote: null });
    }
    valid.add(key);
  }
  const clean = (part: string, keep: (key: string) => boolean) =>
    part
      .replace(MARK, (mark, type: string, id: string) => (keep(`${type}:${id}`) ? mark : ""))
      .replace(/[ \t]+([.,;:])/g, "$1")
      .trim();
  return {
    answer: clean(library, (key) => valid.has(key)),
    citations,
    outside: outside ? clean(outside, () => false) || null : null,
  };
}
