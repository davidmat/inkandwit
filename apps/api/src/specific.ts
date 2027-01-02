/**
 * Keeps the Librarian's suggestions and cards specific to the owner's library (issue #160,
 * decisions 460 to 463). Two halves:
 *
 * - `libraryEvidence` is what a run sees of the owner's own material before it suggests or posts
 *   anything: recent items with their summaries, the owner's highlights and notes, and Encyclopedia
 *   pages, each with the id it is cited by. Without it the only thing a run could search for was a
 *   Topic name, and a Topic name finds primers ("What is AI?").
 * - `specificity` is the check every suggestion and card made on the Librarian's own goes through:
 *   it must name something in the library it builds on, its words must mention that thing, and a
 *   suggestion must not be a primer. A refused draft tells the model why, so it can do better or say
 *   nothing.
 */
import type { CardRef } from "@library/schema";
import { avoids, Members } from "./membership";

/** What a suggestion or card may build on: the owner's own material. */
export type AnchorType = "item" | "highlight" | "page" | "entry" | "collection";
export const ANCHOR_TYPES: ReadonlySet<string> = new Set<AnchorType>([
  "item",
  "highlight",
  "page",
  "entry",
  "collection",
]);

export interface Anchor {
  type: AnchorType;
  id: string;
  /** Everything the words of a suggestion may pick up: title, quote, note, summary. */
  text: string;
}

/** Scripts written without a space between words, where a word has no edge to look for. */
const UNSPACED = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}]/u;

/**
 * The first of these subjects (Membership's exclusions, Topics the owner avoids) that one of the
 * texts names, ignoring case. Whole words only (decision 460), so an exclusion such as "ai" or
 * "war" does not take out "again" or "software".
 */
export function excludedBy(
  subjects: readonly string[],
  texts: readonly (string | null)[],
): string | null {
  const text = texts.join("\n");
  return (
    subjects.find((subject) => {
      const words = subject.trim();
      if (!words) return false;
      const literal = words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(
        UNSPACED.test(words) ? literal : `(?<![\\p{L}\\p{N}])${literal}(?![\\p{L}\\p{N}])`,
        "iu",
      ).test(text);
    }) ?? null
  );
}

/** How many of each a run is shown. */
const EVIDENCE_ITEMS = 15;
const EVIDENCE_HIGHLIGHTS = 15;
const EVIDENCE_PAGES = 12;

const clip = (value: string | null | undefined, length: number) => {
  const flat = (value ?? "").replace(/\s+/g, " ").trim();
  return flat.length > length ? `${flat.slice(0, length - 1)}…` : flat;
};

/**
 * The owner's own material, as prompt lines a run can cite: the items they touched most recently
 * (shelf, Topics, summary), their latest highlights with any note, and the Encyclopedia pages
 * changed most recently.
 */
export async function libraryEvidence(
  db: D1Database,
  userId: string,
  /** Topics the owner avoids and Membership exclusions: material that names one is left out. */
  avoid: readonly string[] = [],
): Promise<string> {
  const clean = (...texts: (string | null)[]) => excludedBy(avoid, texts) === null;
  const [items, highlights, pages] = await Promise.all([
    db
      .prepare(
        `SELECT i.id, COALESCE(NULLIF(TRIM(i.title), ''), i.url) AS title, i.shelf,
           (SELECT json_extract(r.data, '$') FROM renditions r WHERE r.user_id = i.user_id AND r.item_id = i.id AND r.kind = 'summary' AND r.deleted_at IS NULL) AS summary,
           (SELECT group_concat(t.name, ', ') FROM item_topics it JOIN topics t ON t.id = it.topic_id AND t.deleted_at IS NULL
              WHERE it.item_id = i.id AND it.deleted_at IS NULL) AS topics,
           (SELECT COUNT(*) FROM highlights h WHERE h.user_id = i.user_id AND h.item_id = i.id AND h.deleted_at IS NULL) AS highlights
         FROM items i WHERE i.user_id = ? AND i.deleted_at IS NULL AND i.do_not_process = 0
         ORDER BY MAX(i.created_at, i.touched_at, i.shelf_changed_at) DESC LIMIT ?`,
      )
      .bind(userId, EVIDENCE_ITEMS * 3)
      .all<{
        id: string;
        title: string;
        shelf: string;
        summary: string | null;
        topics: string | null;
        highlights: number;
      }>(),
    db
      .prepare(
        `SELECT h.id, h.item_id, h.quote, COALESCE(NULLIF(TRIM(i.title), ''), i.url) AS title,
           (SELECT n.body FROM notes n WHERE n.user_id = h.user_id AND n.target_type = 'highlight' AND n.target_id = h.id AND n.deleted_at IS NULL LIMIT 1) AS note,
           (SELECT json_extract(r.data, '$') FROM renditions r WHERE r.user_id = i.user_id AND r.item_id = i.id AND r.kind = 'summary' AND r.deleted_at IS NULL) AS summary,
           (SELECT group_concat(t.name, ', ') FROM item_topics it JOIN topics t ON t.id = it.topic_id AND t.deleted_at IS NULL
              WHERE it.item_id = i.id AND it.deleted_at IS NULL) AS topics
         FROM highlights h JOIN items i ON i.id = h.item_id AND i.deleted_at IS NULL AND i.do_not_process = 0
         WHERE h.user_id = ? AND h.deleted_at IS NULL ORDER BY h.created_at DESC LIMIT ?`,
      )
      .bind(userId, EVIDENCE_HIGHLIGHTS * 3)
      .all<{
        id: string;
        item_id: string;
        quote: string;
        title: string;
        note: string | null;
        summary: string | null;
        topics: string | null;
      }>(),
    db
      .prepare(
        `SELECT id, title, kind, summary FROM pages WHERE user_id = ? AND deleted_at IS NULL AND status = 'active' AND kind <> 'source'
         ORDER BY updated_at DESC LIMIT ?`,
      )
      .bind(userId, EVIDENCE_PAGES)
      .all<{ id: string; title: string; kind: string; summary: string }>(),
  ]);
  const shownItems = items.results
    .filter((i) => clean(i.title, i.summary, i.topics))
    .slice(0, EVIDENCE_ITEMS);
  const hidden = new Set(
    items.results.filter((i) => !clean(i.title, i.summary, i.topics)).map((i) => i.id),
  );
  const shownHighlights = highlights.results
    .filter((h) => !hidden.has(h.item_id) && clean(h.title, h.quote, h.note, h.summary, h.topics))
    .slice(0, EVIDENCE_HIGHLIGHTS);
  const shownPages = pages.results.filter((p) => clean(p.title, p.summary));
  const sections: string[] = [];
  if (shownItems.length)
    sections.push(
      `Items the owner saved or touched most recently:\n${shownItems
        .map(
          (i) =>
            `- [item:${i.id}] “${clip(i.title, 160)}” (${i.shelf}${i.topics ? `; ${i.topics}` : ""}${
              i.highlights ? `; ${i.highlights} highlights` : ""
            })${i.summary ? `\n  ${clip(i.summary, 280)}` : ""}`,
        )
        .join("\n")}`,
    );
  if (shownHighlights.length)
    sections.push(
      `The owner's latest highlights (the strongest sign of what they care about):\n${shownHighlights
        .map(
          (h) =>
            `- [highlight:${h.id}] in [item:${h.item_id}] “${clip(h.title, 80)}”: “${clip(h.quote, 280)}”${
              h.note ? `\n  Their note: ${clip(h.note, 200)}` : ""
            }`,
        )
        .join("\n")}`,
    );
  if (shownPages.length)
    sections.push(
      `Encyclopedia pages changed most recently:\n${shownPages
        .map(
          (p) =>
            `- [page:${p.id}] “${clip(p.title, 120)}” (${p.kind})${p.summary ? `: ${clip(p.summary, 200)}` : ""}`,
        )
        .join("\n")}`,
    );
  if (sections.length) return sections.join("\n\n");
  return items.results.length
    ? "(everything recent is on a subject the owner avoids or excludes)"
    : "(the library holds nothing yet)";
}

/** Loads the anchors a draft names; ones that are not the owner's (or are gone) are left out. */
export async function anchorsOf(
  db: D1Database,
  userId: string,
  refs: readonly { type: string; id: string }[],
): Promise<Anchor[]> {
  const query: Record<AnchorType, string> = {
    item: `SELECT COALESCE(NULLIF(TRIM(title), ''), url) || ' ' || COALESCE((SELECT json_extract(r.data, '$') FROM renditions r WHERE r.user_id = items.user_id AND r.item_id = items.id AND r.kind = 'summary' AND r.deleted_at IS NULL), '') AS text
           FROM items WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
    highlight: `SELECT h.quote || ' ' || COALESCE(i.title, '') || ' ' || COALESCE((SELECT n.body FROM notes n WHERE n.user_id = h.user_id AND n.target_type = 'highlight' AND n.target_id = h.id AND n.deleted_at IS NULL LIMIT 1), '') AS text
           FROM highlights h JOIN items i ON i.id = h.item_id AND i.deleted_at IS NULL WHERE h.user_id = ? AND h.id = ? AND h.deleted_at IS NULL`,
    page: "SELECT title || ' ' || summary AS text FROM pages WHERE user_id = ? AND id = ? AND deleted_at IS NULL AND status = 'active'",
    entry:
      "SELECT COALESCE(NULLIF(TRIM(title), ''), url) || ' ' || COALESCE(summary, '') AS text FROM entries WHERE user_id = ? AND id = ? AND deleted_at IS NULL",
    collection:
      "SELECT name AS text FROM collections WHERE user_id = ? AND id = ? AND deleted_at IS NULL",
  };
  const seen = new Set<string>();
  const anchors: Anchor[] = [];
  for (const ref of refs) {
    if (!ANCHOR_TYPES.has(ref.type) || seen.has(`${ref.type}:${ref.id}`)) continue;
    seen.add(`${ref.type}:${ref.id}`);
    const type = ref.type as AnchorType;
    const row = await db
      .prepare(query[type])
      .bind(userId, ref.id)
      .first<{ text: string | null }>()
      .catch(() => null);
    if (row) anchors.push({ type, id: ref.id, text: row.text ?? "" });
  }
  return anchors;
}

/**
 * Words that say nothing about a particular thing: function words, and the vocabulary of every
 * generic suggestion ("an overview of the topic, its key concepts and applications").
 */
const EMPTY = new Set(
  `about above after again also among another around because been before being below between both
  could does doing down during each even every from further have having here into itself just more
  most much must only other over same should since some such than that their theirs them then there
  these they this those through under until very what when where which while whom whose will with
  within without would your yours owner owners library item items article articles piece pieces
  read reading highlight highlights page pages note notes saved overview introduction intro primer
  guide basics basic beginner beginners explained explainer explains definition define defined
  meaning concept concepts topic topics subject general broad comprehensive complete
  ultimate essential essentials fundamentals fundamental summary summarises summarizes covers
  covering cover discusses discussing discussion explores exploring explore insights insight
  application applications applied uses using used useful relevant interest interested interesting
  important worth related relates relation key points thing things today recent recently latest
  current understanding understand learn learning know knowledge information resource resources
  website site source sources effects effect causes cause impact impacts future trends trend world
  https http html people new good great best like well make makes made work works field area areas`
    .split(/\s+/)
    .filter(Boolean),
);

const LATIN = /\p{Script=Latin}/u;

/** A light plural stem, so "queues" mentions "queue" and "retries" mentions "retry". */
function stem(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

/** The distinctive words of a text: lower-case, four letters or more, not empty vocabulary. */
export function distinctiveWords(value: string, alsoEmpty: ReadonlySet<string> = new Set()) {
  const words = new Set<string>();
  for (const original of value
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) ?? []) {
    const raw = original.toLowerCase();
    const word = raw.replace(/['-]+$/, "").replace(/'s$/, "");
    // Short words say little, except acronyms ("RAG", "TCP"), which name a particular thing.
    const acronym = /^\p{Lu}{3,}$/u.test(original);
    if (word.length < 4 && !/\d/.test(word) && !acronym) continue;
    if (EMPTY.has(word) || alsoEmpty.has(word) || alsoEmpty.has(stem(word))) continue;
    words.add(stem(word));
  }
  return words;
}

/**
 * A primer: an introduction to a broad subject, which is never news to someone who already reads
 * about it. Encyclopedia-style reference pages count (Wikipedia is a primer here; the owner's own
 * Encyclopedia is where reference knowledge lives).
 */
export function isPrimer(title: string | null, url: string): boolean {
  const name = (title ?? "").trim();
  if (
    /^(what\s+(is|are)\b|what's\b|an?\s+(introduction|intro|overview|primer|beginner'?s guide)\b|introduction\s+to\b|intro\s+to\b|overview\s+of\b|the\s+basics\s+of\b)/i.test(
      name,
    )
  )
    return true;
  if (/\b101\b|\bfor\s+beginners\b|\bbeginner'?s\s+guide\b/i.test(name)) return true;
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    if (/(^|\.)wikipedia\.org$|(^|\.)britannica\.com$/.test(host)) return true;
  } catch {
    // Not a web address: the caller refuses it for that.
  }
  return false;
}

export interface SpecificityInput {
  /** What the owner reads: the card's body or the suggestion's reason. */
  words: string;
  /** What it builds on. */
  refs: readonly { type: string; id: string }[];
  /** At least this many anchors (two for a connection or a contradiction). */
  minAnchors?: number;
  /** For a suggestion: what is suggested, checked for primers. */
  suggestion?: { title: string | null; url: string };
  /** Topic names, which are too broad to count as a mention. */
  topicNames?: readonly string[];
}

/**
 * Null when the draft is specific; otherwise what is wrong, phrased for the model. Specific means:
 * it names enough of the owner's own material, its words mention at least one of those things by a
 * distinctive word (not a Topic name, not "overview"), and a suggestion is not a primer.
 */
export async function specificity(
  db: D1Database,
  userId: string,
  input: SpecificityInput,
): Promise<string | null> {
  if (input.suggestion && isPrimer(input.suggestion.title, input.suggestion.url))
    return "it is a primer or overview of a broad subject; suggest only what goes further than what the owner already has (a follow-up, a counterpoint, a primary source, the next step)";
  const anchors = await anchorsOf(db, userId, input.refs);
  const need = input.minAnchors ?? 1;
  if (anchors.length < need)
    return need > 1
      ? `name in refs at least ${need} things in the library it is about (items, highlights, pages)`
      : "name in refs (or because) the item, highlight or page in the library it builds on; a suggestion or card about no particular thing is generic";
  const topicWords = new Set<string>();
  for (const name of input.topicNames ?? [])
    for (const word of distinctiveWords(name)) topicWords.add(word);
  const said = distinctiveWords(input.words, topicWords);
  const mentions = anchors.filter((a) => {
    const words = [...distinctiveWords(a.text, topicWords)];
    // Material with no distinctive word in Latin script (a Chinese or Japanese title and no
    // summary yet) cannot be matched against an English card, so it is not held against it.
    if (/\p{L}/u.test(a.text) && !LATIN.test(a.text)) return true;
    // Material named only by a Topic's words (an item titled "Kubernetes" on that Topic) is
    // mentioned by naming it.
    if (!words.length) {
      // Nothing distinctive at all ("Why Go?"): any word of it, short ones too, counts.
      const short = (v: string) =>
        new Set((v.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !EMPTY.has(w)));
      const plain = short(input.words);
      if ([...short(a.text)].some((w) => plain.has(w))) return true;
      // A title made only of everyday words ("The Future of Work") is mentioned by quoting it.
      const flat = (v: string) => ` ${(v.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ")} `;
      return flat(a.text).trim().length > 0 && flat(input.words).includes(flat(a.text));
    }
    return words.some((w) => said.has(w));
  });
  if (mentions.length < need)
    return "the text never says which of the things it cites it is about; name the idea, claim, person or tool from them that it builds on, in words the owner will recognise";
  return null;
}

/** Library refs worth showing on a card, without duplicates. */
export function anchorRefs(refs: readonly { type: string; id: string }[]): CardRef[] {
  const seen = new Set<string>();
  const out: CardRef[] = [];
  for (const ref of refs) {
    const key = `${ref.type}:${ref.id}`;
    if (!ANCHOR_TYPES.has(ref.type) || seen.has(key)) continue;
    seen.add(key);
    out.push({ type: ref.type as CardRef["type"], id: ref.id });
  }
  return out;
}

/** The owner's Topic names, which a suggestion's words must go beyond. */
export async function topicNames(db: D1Database, userId: string): Promise<string[]> {
  const { results } = await db
    .prepare("SELECT name FROM topics WHERE user_id = ? AND deleted_at IS NULL LIMIT 500")
    .bind(userId)
    .all<{ name: string }>();
  return results.map((r) => r.name);
}

/** How many words in a row a web search may share with the owner's highlights or notes. */
const PRIVATE_RUN = 6;

/**
 * Whether a web search carries the owner's own words: six or more words in a row from one of
 * their 2,000 newest highlights or notes. A backstop, not a guarantee: a paraphrase passes. A search goes to an outside provider; it names an idea or a
 * title, never a passage the owner kept (decision 460).
 */
export async function quotesPrivateText(
  db: D1Database,
  userId: string,
  query: string,
): Promise<boolean> {
  const words = (value: string) => value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const asked = words(query);
  if (asked.length < PRIVATE_RUN) return false;
  const runs = new Set<string>();
  for (let i = 0; i + PRIVATE_RUN <= asked.length; i++)
    runs.add(asked.slice(i, i + PRIVATE_RUN).join(" "));
  const { results } = await db
    .prepare(
      `SELECT quote AS text, created_at FROM highlights WHERE user_id = ? AND deleted_at IS NULL
       UNION ALL SELECT body, created_at FROM notes WHERE user_id = ? AND deleted_at IS NULL
       ORDER BY created_at DESC LIMIT 2000`,
    )
    .bind(userId, userId)
    .all<{ text: string }>();
  for (const { text } of results) {
    const kept = ` ${words(text).join(" ")} `;
    for (const run of runs) if (kept.includes(` ${run} `)) return true;
  }
  return false;
}

/** The longest path and query, in characters, of an address an agent names by itself. */
export const MAX_ADDRESS_TAIL = 1000;

/** An address's path and query; empty when it is no address. */
export function tailOf(address: string): string {
  if (!URL.canParse(address)) return "";
  const { pathname, search } = new URL(address);
  return pathname + search;
}

/**
 * Whether an address repeats the owner's highlights or notes, as a web search may not either. All
 * of it is read, its host and its fragment too, decoded as often as it was encoded (three times
 * at most). Like `quotesPrivateText` a backstop, not a guarantee.
 */
export async function addressQuotes(
  db: D1Database,
  userId: string,
  address: string,
): Promise<boolean> {
  let words = address;
  for (let times = 0; times < 3; times++) {
    const decoded = words.replace(/(?:%[0-9a-f]{2})+/gi, (encoded) => {
      try {
        return decodeURIComponent(encoded);
      } catch {
        // Not every address decodes; this part is read as it is.
        return encoded;
      }
    });
    if (decoded === words) break;
    words = decoded;
  }
  return quotesPrivateText(db, userId, words.replaceAll(/[+_]/g, " "));
}

/**
 * What a run's evidence leaves out (decision 460): Topics the owner avoids (`avoids`)
 * and the subjects Membership excludes, so such material is never a seed for a card or a search.
 */
export async function avoidedSubjects(db: D1Database, userId: string): Promise<string[]> {
  const members = new Members(db, userId);
  const [membership, interests] = await Promise.all([members.get(), members.interests()]);
  return [
    ...interests.filter((i) => i.kind === "topic" && avoids(i)).map((i) => i.key),
    ...membership.settings.exclusions,
  ];
}
