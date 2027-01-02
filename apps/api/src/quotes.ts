/**
 * Whether something says what it is quoted as saying, checked in code and not by a model. A card
 * that sets two texts against each other quotes both (decision 1824), and a starter draft quotes
 * only what it cites (decision 1827).
 */
import { contentText } from "@library/reader/text";
import type { Block } from "@library/schema";

/** The shortest and longest passage a card quotes, in characters. */
export const QUOTE_MIN = 20;
export const QUOTE_MAX = 300;

/** A text as it is compared: one case, one kind of quotation mark and dash, one space. */
function plain(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\u00ad\u200b-\u200d\ufeff]/g, "")
    .replace(/[‘’‚‛`´]/g, "'")
    .replace(/[“”„«»]/g, '"')
    .replace(/[‐‑‒–—―−]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Whether a text holds these words in this order, whatever its case, spaces and kind of marks. */
export function holds(text: string, quote: string): boolean {
  // The marks around a passage and where it was cut are the writer's, not the source's.
  const words = plain(quote).replace(/^["'.… ]+|["'.…,;: ]+$/g, "");
  return words.length > 0 && plain(text).includes(words);
}

/** Passages in quotation marks that are long enough to be a quotation and not a name. */
export function quotationsIn(line: string): string[] {
  // Straight marks say nothing of which opens and which closes, so they are taken in pairs.
  const straight = line.split('"').filter((_, i, parts) => i % 2 === 1 && i < parts.length - 1);
  const curly = [...line.matchAll(/“([^“”]+)”|„([^„“”]+)[“”]|«([^«»]+)»/g)].map(
    (m) => m[1] ?? m[2] ?? m[3] ?? "",
  );
  return [...straight, ...curly].filter((quote) => quote.trim().length >= 12);
}

const MARKS = /\s*\[(?:item|highlight|note|page|figure):[A-Za-z0-9-]+\]/g;

/** A kind of thing that can be quoted: how its own words are read. */
const WORDS_OF: Partial<Record<string, string>> = {
  item: `SELECT c.blocks AS words FROM items i JOIN contents c ON c.item_id = i.id
         WHERE i.user_id = ? AND i.id = ? AND i.deleted_at IS NULL AND i.do_not_process = 0`,
  highlight: `SELECT h.quote AS words FROM highlights h JOIN items i ON i.id = h.item_id
         WHERE h.user_id = ? AND h.id = ? AND h.deleted_at IS NULL AND i.deleted_at IS NULL
           AND i.do_not_process = 0`,
  note: `SELECT n.body AS words FROM notes n JOIN items i ON i.id = n.item_id
         WHERE n.user_id = ? AND n.id = ? AND n.deleted_at IS NULL AND i.deleted_at IS NULL
           AND i.do_not_process = 0`,
  page: "SELECT body AS words FROM pages WHERE user_id = ? AND id = ? AND deleted_at IS NULL AND status = 'active'",
};

/**
 * The words of an item, a highlight, a note or a page that may be quoted, or null when there are none to
 * read: it is gone, or its item is marked "do not process".
 */
export async function wordsOf(
  db: D1Database,
  userId: string,
  ref: { type: string; id: string },
): Promise<string | null> {
  const query = WORDS_OF[ref.type];
  if (!query) return null;
  const row = await db.prepare(query).bind(userId, ref.id).first<{ words: string | null }>();
  if (!row?.words) return null;
  if (ref.type === "item") return contentText(JSON.parse(row.words) as Block[]);
  return ref.type === "page" ? row.words.replace(MARKS, "") : row.words;
}

/**
 * Why a card's quotes do not stand, phrased for the model, or null. Each quote that is given must
 * be in what it is said to be from, word for word; `need` is how many of the things cited must be
 * quoted.
 */
export async function quoteProblem(
  db: D1Database,
  userId: string,
  refs: readonly { type: string; id: string; quote?: string | null | undefined }[],
  need: number,
): Promise<string | null> {
  const quoted = new Set<string>();
  for (const ref of refs) {
    const quote = ref.quote?.trim();
    if (!quote) continue;
    const words = await wordsOf(db, userId, ref);
    const named = `[${ref.type}:${ref.id}]`;
    if (words === null)
      return `${named} cannot be quoted: give a quote from an item, a highlight or a page that is there to read`;
    if (!holds(words, quote))
      return `“${quote.slice(0, 120)}” is not in ${named}, word for word: read it and quote what it says, or post nothing`;
    // A highlight may be shorter than a quote has to be; then it is quoted whole.
    if (quote.length < QUOTE_MIN && !holds(quote, words))
      return `the quote from ${named} is too short to show what it says: quote ${QUOTE_MIN} characters or more`;
    quoted.add(`${ref.type}:${ref.id}`);
  }
  return quoted.size < need
    ? `quote what each side says: give a quote, word for word, with ${need} of the refs`
    : null;
}
