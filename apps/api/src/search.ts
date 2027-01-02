/**
 * Search (docs/architecture.md, "Search"; decision 24): keyword matches from the D1 full-text
 * index and meaning-based matches from Vectorize, asked side by side and merged by reciprocal rank
 * fusion, narrowed by item type, Topic and Collection. Items, highlights, notes and Encyclopedia pages of every kind
 * are indexed.
 */
import { BudgetRefused, type Models } from "@library/ai";
import type { ItemType, SearchKind, SearchResponse, SearchResult } from "@library/schema";
import { logEvent } from "@library/schema/logs";
import { plainWords } from "./encyclopedia/text";
import { nearestPassages, passageTexts } from "./passages";
import { reembedding } from "./reembed";
import { entriesWhere, unindexSql } from "./search-entries";
import { looseQuery, stem, tellingWords, wordsOf } from "./search-words";
import { queryVectors, type VectorKind } from "./vectors";

/**
 * Most bytes of a text that are indexed: what a row of the index holds (2 MB), with room for the
 * summary, tags and transcripts added later. An item's own row is cut at the same size (decision
 * 1882), so every word that is kept is found.
 */
export const MAX_BODY = 1_800_000;
/** Most bytes of an index entry once more was added to it. */
const MAX_ENTRY = 1_950_000;

/** The start of a text that takes at most `bytes`, as it is stored. */
export function startOf(text: string, bytes: number): string {
  if (text.length * 3 <= bytes) return text;
  const encoded = new TextEncoder().encode(text);
  return encoded.byteLength <= bytes
    ? text
    : // A character cut in half at the end is left out.
      new TextDecoder().decode(encoded.subarray(0, bytes), { stream: true });
}
/** Ranks from each list are fused with this constant (the usual value for reciprocal rank fusion). */
const RRF_K = 60;

const ONE = "user_id = ?1 AND kind = ?2 AND target_id = ?3";

/**
 * A new entry's number: above every number in use in either table, so that it never meets an
 * entry of a release that did not write `search_entries`.
 */
const NEXT = `1 + MAX(COALESCE((SELECT MAX(entry) FROM search_entries), 0),
  COALESCE((SELECT rowid FROM search_index ORDER BY rowid DESC LIMIT 1), 0))`;

/** Statements that (re)index one thing for keyword search. */
export function indexStatements(
  db: D1Database,
  userId: string,
  kind: SearchKind,
  targetId: string,
  itemId: string | null,
  title: string,
  body: string,
): D1PreparedStatement[] {
  return [
    ...unindexStatements(db, userId, kind, targetId),
    db
      .prepare(
        `INSERT INTO search_entries (entry, user_id, kind, target_id, item_id)
         VALUES (${NEXT}, ?1, ?2, ?3, ?4)`,
      )
      .bind(userId, kind, targetId, itemId ?? ""),
    db
      .prepare(
        `INSERT INTO search_index (rowid, title, body, user_id, kind, target_id, item_id)
         SELECT entry, ?4, ?5, user_id, kind, target_id, item_id FROM search_entries WHERE ${ONE}`,
      )
      .bind(userId, kind, targetId, title, startOf(body, MAX_BODY)),
  ];
}

export function unindexStatements(
  db: D1Database,
  userId: string,
  kind: SearchKind,
  targetId: string,
): D1PreparedStatement[] {
  return unindexSql(ONE).map((sql) => db.prepare(sql).bind(userId, kind, targetId));
}

/**
 * The statements that put a page's search entry in step with its current revision. A source page
 * has none: it restates its item, which search finds already (decisions 256 and 1854).
 */
export function reindexPageStatements(
  db: D1Database,
  userId: string,
  pageId: string,
): D1PreparedStatement[] {
  return [
    ...unindexStatements(db, userId, "page", pageId),
    db
      .prepare(
        `INSERT INTO search_entries (entry, user_id, kind, target_id, item_id)
         SELECT ${NEXT}, user_id, 'page', id, COALESCE(item_id, '') FROM pages
         WHERE user_id = ? AND id = ? AND deleted_at IS NULL AND status = 'active'
           AND kind <> 'source'`,
      )
      .bind(userId, pageId),
    db
      .prepare(
        `INSERT INTO search_index (rowid, title, body, user_id, kind, target_id, item_id)
         SELECT e.entry, p.title, p.summary || char(10) || p.body, e.user_id, e.kind, e.target_id, e.item_id
         FROM search_entries e JOIN pages p ON p.id = e.target_id
         WHERE e.user_id = ? AND e.kind = 'page' AND e.target_id = ?`,
      )
      .bind(userId, pageId),
  ];
}

/**
 * Adds text to an item's index entry (its summary, tags and Topics) without losing its body. An
 * entry with no room for it stays as it is.
 */
export function appendToItemIndex(
  db: D1Database,
  userId: string,
  itemId: string,
  extra: string,
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE search_index SET body = body || ?4 WHERE ${entriesWhere(ONE)}
       AND length(CAST(body AS BLOB)) + length(CAST(?4 AS BLOB)) <= ${MAX_ENTRY}`,
    )
    .bind(userId, "item", itemId, `\n\n${extra}`);
}

/** The statements that put a highlight or a note under the item it belongs to now. */
export function moveInIndexStatements(
  db: D1Database,
  userId: string,
  kind: "highlight" | "note",
  targetId: string,
): D1PreparedStatement[] {
  const item = `COALESCE((SELECT item_id FROM ${kind}s WHERE user_id = ?1 AND id = ?3), '')`;
  return [
    db.prepare(`UPDATE search_index SET item_id = ${item} WHERE ${entriesWhere(ONE)}`),
    db.prepare(`UPDATE search_entries SET item_id = ${item} WHERE ${ONE}`),
  ].map((statement) => statement.bind(userId, kind, targetId));
}

/**
 * Turns what the owner typed into an FTS5 query: every word must match, as a prefix for the last
 * one, so search works while typing. Quotes and operators are not passed through.
 */
export function ftsQuery(q: string): string | null {
  const words = wordsOf(q);
  if (!words.length) return null;
  return words
    .slice(0, 12)
    .map((word, i, all) => `"${word}"${i === all.length - 1 ? "*" : ""}`)
    .join(" ");
}

/** The same for a name alone: every word from its start, in any order, in the title. */
export function titleQuery(q: string): string | null {
  const words = q.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!words.length) return null;
  return `title : (${words
    .slice(0, 12)
    .map((word) => `"${word}"*`)
    .join(" AND ")})`;
}

export interface SearchFilters {
  type?: ItemType | undefined;
  topic?: string | undefined;
  collection?: string | undefined;
  kind?: SearchKind | undefined;
  /** Only what belongs to an item saved from this moment on, or before this one. */
  savedFrom?: number | undefined;
  savedBefore?: number | undefined;
  /**
   * Leaves out results from items marked "do not process" before the limit is counted (decision
   * 734). Only the ranked candidates are looked at, so a library where many marked items rank
   * first can still give a short page.
   */
  skipWithheld?: boolean | undefined;
  /** How long to wait for the matches by meaning, in milliseconds (decision 1851). */
  patience?: number | undefined;
}

interface Hit {
  kind: SearchKind;
  id: string;
  /** For a keyword hit, the indexed words around the match: read with it, never by a scan (#265). */
  body?: string;
  /** The keyword match is in the body: `body` is the text around it. */
  inBody?: boolean;
  /** For an item found by meaning, which of its passages was nearer than the item as a whole. */
  passage?: number;
}

/** Marks the start of a match in an FTS5 excerpt; removed before anything is shown. */
const MARK = "\u0002";
/**
 * An entry without some of the words counts when it scores at least this share of the best one
 * (BM25, where less is better). A long text holds most of any few words somewhere, and scores low.
 */
const NEAR_BEST = 0.4;

/** How long a search waits for meaning while somebody types, and when a run or an assistant asks. */
export const TYPING_PATIENCE = 1_500;
const PATIENCE = 10_000;
/** The most matches Vectorize gives when neither values nor metadata are asked for. */
const MOST_VECTORS = 100;

export async function search(
  db: D1Database,
  vectors: VectorizeIndex,
  models: Models | null,
  userId: string,
  q: string,
  filters: SearchFilters,
  limit: number,
): Promise<SearchResponse> {
  const pool = Math.max(limit * 3, 50);
  const [keyword, meaning] = await Promise.all([
    keywordHits(db, userId, q, filters, limit, pool),
    models ? meaningHits(db, vectors, models, userId, q, filters) : null,
  ]);

  const fused = new Map<string, { hit: Hit; score: number; by: Set<"keyword" | "meaning"> }>();
  const add = (hits: Hit[], by: "keyword" | "meaning") =>
    hits.forEach((hit, rank) => {
      const key = `${hit.kind}:${hit.id}`;
      const entry = fused.get(key) ?? { hit: { ...hit }, score: 0, by: new Set() };
      if (hit.passage !== undefined) entry.hit.passage = hit.passage;
      entry.score += 1 / (RRF_K + rank + 1);
      entry.by.add(by);
      fused.set(key, entry);
    });
  add(keyword, "keyword");
  add(meaning ?? [], "meaning");
  const ranked = [...fused.values()].sort((a, b) => b.score - a.score);

  const results: SearchResult[] = [];
  // The results whose excerpt is the passage that was found, not the item's summary.
  const passages = new Map<string, number>();
  // Down the ranking until the page is full: a few more than it holds at a time, since what was
  // deleted or is outside the filters falls out here.
  for (let at = 0; at < ranked.length && results.length < limit; at += limit + 10) {
    const some = ranked.slice(at, at + limit + 10);
    const described = await describeHits(
      db,
      userId,
      some.map((entry) => entry.hit),
      q,
      filters,
    );
    some.forEach((entry, i) => {
      const found = described[i];
      if (!found || results.length >= limit) return;
      const { marked, ...result } = found;
      if (marked && filters.skipWithheld) return;
      const { kind, id, passage, inBody } = entry.hit;
      if (kind === "item" && passage !== undefined && !inBody && !marked) passages.set(id, passage);
      results.push({
        ...result,
        matchedBy: [...entry.by].sort(),
        score: Number(entry.score.toFixed(6)),
        ...(marked ? { withheld: true } : {}),
      });
    });
  }
  if (passages.size) {
    const texts = await passageTexts(db, userId, passages);
    for (const result of results) {
      const text = result.kind === "item" ? texts.get(result.id) : undefined;
      if (text) result.snippet = snippet(text, q);
    }
  }
  return { results, meaning: meaning !== null };
}

/**
 * The hits by meaning, or null when there is no such half now: the Librarian rests (decisions 32
 * and 840), the library is being embedded again, the model or the vector index failed, or they
 * took too long. It never throws, because the keyword half is an answer by itself (decision 1851).
 */
async function meaningHits(
  db: D1Database,
  vectors: VectorizeIndex,
  models: Models,
  userId: string,
  q: string,
  filters: SearchFilters,
): Promise<Hit[] | null> {
  const narrowed = filters.kind || itemConditions(filters).sql;
  const find = async (): Promise<Hit[] | null> => {
    // While the library is re-embedded with a new model, old and new vectors cannot be compared.
    if (await reembedding(db, userId)) return null;
    const [vector] = await models.embed([q], "standard", "query");
    if (!vector) return null;
    const [things, passages] = await Promise.all([
      queryVectors(vectors, userId, vector, narrowed ? MOST_VECTORS : 50),
      !filters.kind || filters.kind === "item" ? nearestPassages(vectors, userId, vector) : [],
    ]);
    // An item is as near as the nearest of itself and its passages, and is one hit (#1038).
    const found = new Map<string, Hit & { score: number }>();
    const near: (Hit & { score: number })[] = [
      ...things.map((m) => ({
        kind: (m.kind === "concept_page" ? "page" : m.kind) as SearchKind,
        id: m.id,
        score: m.score,
      })),
      ...passages.map((m) => ({
        kind: "item" as const,
        id: m.itemId,
        passage: m.n,
        score: m.score,
      })),
    ].sort((a, b) => b.score - a.score);
    for (const hit of near) {
      const key = `${hit.kind}:${hit.id}`;
      if (hit.score < models.queryMinSimilarity || found.has(key)) continue;
      if (!filters.kind || hit.kind === filters.kind) found.set(key, hit);
    }
    return [...found.values()];
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), filters.patience ?? PATIENCE);
  });
  const work = find();
  try {
    const found = await Promise.race([work, late]);
    if (found !== "late") return found;
    // What it still comes to is nobody's any more, a failure included.
    work.catch(() => {});
    searchFault("slow");
    return null;
  } catch (error) {
    if (!(error instanceof BudgetRefused)) {
      searchFault("failed");
      console.error("search by meaning failed", error);
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Tells the keeper that a search went without its meaning half, never what was looked for. */
function searchFault(kind: "failed" | "slow"): void {
  logEvent({
    message: `A search was answered by keyword alone (${kind})`,
    "event.name": "search.meaning",
    kind,
  });
}

/**
 * The entries that hold every word of the query, best first, and when they do not fill the page,
 * below them those that hold most of its words (decision 1850).
 */
export async function keywordHits(
  db: D1Database,
  userId: string,
  q: string,
  filters: SearchFilters,
  limit: number,
  pool: number,
): Promise<Hit[]> {
  const match = ftsQuery(q);
  if (!match) return [];
  const only = allowed(userId, filters);
  type Row = { kind: SearchKind; target_id: string; body: string };
  const { results: whole } = await db
    .prepare(
      // Only the words around the match, not the whole article, are read for the snippet. The
      // match is marked, so a hit in the title alone (whose body excerpt is just its start) and
      // one found through a stem or a diacritic are told apart from a literal one.
      `SELECT kind, target_id, snippet(search_index, 1, '${MARK}', '', ' ', 48) AS body
       FROM search_index WHERE search_index MATCH ? AND user_id = ? ${only.sql}
       ORDER BY bm25(search_index, 5.0, 1.0) LIMIT ?`,
    )
    .bind(match, userId, ...only.values, pool)
    .all<Row>();
  const loose = whole.length < limit ? looseQuery(q) : null;
  let most: Row[] = [];
  if (loose) {
    // The best entries with any of the words, then how many of them each holds: FTS5 itself can
    // ask for all or for any, not for most.
    const held = loose.words
      .map(
        () =>
          "(SELECT COUNT(*) FROM search_index WHERE search_index MATCH ? AND rowid = near.entry)",
      )
      .join(" + ");
    ({ results: most } = await db
      .prepare(
        `WITH near AS MATERIALIZED (
           SELECT rowid AS entry, kind, target_id, bm25(search_index, 5.0, 1.0) AS rank_,
             snippet(search_index, 1, '${MARK}', '', ' ', 48) AS body
           FROM search_index WHERE search_index MATCH ? AND user_id = ? ${only.sql}
           ORDER BY rank_ LIMIT ?),
         counted AS MATERIALIZED (SELECT near.*, ${held} AS held FROM near)
         SELECT kind, target_id, body FROM counted
         WHERE held = ? OR (held >= ? AND rank_ <= ${NEAR_BEST} * (SELECT MIN(rank_) FROM near))
         ORDER BY rank_`,
      )
      .bind(
        loose.words.join(" OR "),
        userId,
        ...only.values,
        pool,
        ...loose.words,
        loose.words.length,
        loose.need,
      )
      .all<Row>());
  }
  const seen = new Set(whole.map((row) => `${row.kind}:${row.target_id}`));
  return [...whole, ...most.filter((row) => !seen.has(`${row.kind}:${row.target_id}`))].map(
    (row) => ({
      kind: row.kind,
      id: row.target_id,
      body: row.body.replaceAll(MARK, ""),
      inBody: row.body.includes(MARK),
    }),
  );
}

/**
 * What an entry of the index must also be to take a place in the results, as conditions of a
 * statement on `search_index`. They are asked there and not of the ranked hits, so that what
 * falls out takes no place from what is further down.
 */
function allowed(userId: string, filters: SearchFilters): { sql: string; values: unknown[] } {
  const kind = filters.kind ? { sql: "AND kind = ?", values: [filters.kind] } : NOTHING;
  const narrow = itemConditions(filters);
  // Narrowed to a type, a Topic, a Collection or the days it was saved on: only what belongs to
  // such an item (#1039). Each match asks for its own item, so a narrow search reads no more of the
  // library than a wide one.
  if (narrow.sql)
    return {
      sql: `${kind.sql} AND kind <> 'page' AND EXISTS (
        SELECT 1 FROM items i WHERE i.id = search_index.item_id AND i.user_id = ?
          AND i.deleted_at IS NULL ${narrow.sql})`,
      values: [...kind.values, userId, ...narrow.values],
    };
  // Entries of an item in Deleted (and its highlights and notes) stay indexed, so a restore needs
  // nothing, but never take a place in the results (#261). Nor does an owner's note on the source
  // page of such an item, which is indexed without the item (an empty item_id).
  return {
    sql: `${kind.sql} AND (item_id IS NULL OR item_id NOT IN (
        SELECT id FROM items WHERE user_id = ? AND deleted_at IS NOT NULL))
      AND NOT (kind = 'note' AND COALESCE(item_id, '') = '' AND target_id IN (
        SELECT n.id FROM notes n JOIN pages p ON p.user_id = n.user_id AND p.id = n.target_id
        JOIN items i ON i.user_id = p.user_id AND i.id = p.item_id
        WHERE n.user_id = ? AND n.target_type = 'concept_page' AND i.deleted_at IS NOT NULL))`,
    values: [...kind.values, userId, userId],
  };
}

const NOTHING: { sql: string; values: unknown[] } = { sql: "", values: [] };

/** The filters through the item `i`, as conditions of a statement; empty when there are none. */
function itemConditions(filters: SearchFilters): { sql: string; values: unknown[] } {
  const conditions: string[] = [];
  const values: unknown[] = [];
  if (filters.type) {
    conditions.push("AND i.type = ?");
    values.push(filters.type);
  }
  if (filters.topic) {
    conditions.push(
      "AND EXISTS (SELECT 1 FROM item_topics t WHERE t.user_id = i.user_id AND t.item_id = i.id AND t.topic_id = ? AND t.deleted_at IS NULL)",
    );
    values.push(filters.topic);
  }
  if (filters.collection) {
    conditions.push(
      "AND EXISTS (SELECT 1 FROM collection_items c WHERE c.user_id = i.user_id AND c.item_id = i.id AND c.collection_id = ? AND c.deleted_at IS NULL)",
    );
    values.push(filters.collection);
  }
  if (filters.savedFrom !== undefined) {
    conditions.push("AND i.created_at >= ?");
    values.push(filters.savedFrom);
  }
  if (filters.savedBefore !== undefined) {
    conditions.push("AND i.created_at < ?");
    values.push(filters.savedBefore);
  }
  return { sql: conditions.join(" "), values };
}

type Described = Omit<SearchResult, "matchedBy" | "score" | "withheld"> & {
  /** The item it belongs to is marked "do not process". */
  marked: boolean;
};

/**
 * Looks hits up in the library (so deleted things and other users' things never show) and applies
 * the filters through the item each belongs to. An item filter leaves pages out. One statement for
 * each kind, in one batch, which is one call when the library is in its member's store (#1035).
 */
async function describeHits(
  db: D1Database,
  userId: string,
  hits: Hit[],
  q: string,
  filters: SearchFilters,
): Promise<(Described | null)[]> {
  const narrow = itemConditions(filters);
  // From the ids to the rows, in that order (`CROSS JOIN`): asked as "id IN (...)", the member's
  // whole library is read to find them (issue #505).
  const kinds: { kind: SearchKind; sql: string; values: unknown[] }[] = [
    {
      kind: "item",
      sql: `SELECT i.id, i.id AS item_id, i.title, i.url, i.do_not_process AS marked, r.data AS text
        FROM json_each(?) j CROSS JOIN items i ON i.id = j.value
        LEFT JOIN renditions r ON r.user_id = i.user_id AND r.item_id = i.id
          AND r.kind = 'summary' AND r.deleted_at IS NULL
        WHERE i.user_id = ? AND i.deleted_at IS NULL ${narrow.sql}`,
      values: narrow.values,
    },
    {
      kind: "highlight",
      sql: `SELECT h.id, h.item_id, i.title, i.url, i.do_not_process AS marked, h.quote AS text
        FROM json_each(?) j CROSS JOIN highlights h ON h.id = j.value
        JOIN items i ON i.id = h.item_id AND i.user_id = h.user_id
        WHERE h.user_id = ? AND h.deleted_at IS NULL AND i.deleted_at IS NULL ${narrow.sql}`,
      values: narrow.values,
    },
    {
      // A note is on an item, or on a page; one on the source page of an item in Deleted is left
      // out with the item, and one on a page is in no Topic, Collection or type.
      kind: "note",
      sql: `SELECT n.id, NULLIF(n.item_id, '') AS item_id, p.id AS page_id, COALESCE(i.title, p.title) AS title,
          i.url, i.do_not_process AS marked, n.body AS text
        FROM json_each(?) j CROSS JOIN notes n ON n.id = j.value
        LEFT JOIN items i ON i.id = n.item_id AND i.user_id = n.user_id AND i.deleted_at IS NULL
        LEFT JOIN pages p ON COALESCE(n.item_id, '') = '' AND p.id = n.target_id
          AND p.user_id = n.user_id AND p.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM items d WHERE d.id = p.item_id AND d.user_id = p.user_id
            AND d.deleted_at IS NOT NULL)
        WHERE n.user_id = ? AND n.deleted_at IS NULL
          AND (i.id IS NOT NULL OR p.id IS NOT NULL) ${narrow.sql}`,
      values: narrow.values,
    },
  ];
  // A page nothing was written on yet is a name and no answer (#1037), and a source page is its
  // item, which is found already (decision 1854).
  if (!narrow.sql)
    kinds.push({
      kind: "page",
      sql: `SELECT p.id, p.item_id, p.title, p.kind AS page_kind, i.do_not_process AS marked,
          p.summary || char(10) || p.body AS text
        FROM json_each(?) j CROSS JOIN pages p ON p.id = j.value
        LEFT JOIN items i ON i.id = p.item_id AND i.user_id = p.user_id
        WHERE p.user_id = ? AND p.deleted_at IS NULL AND p.status = 'active' AND trim(p.body) <> ''
          AND p.kind <> 'source'`,
      values: [],
    });

  const asked = kinds.flatMap((one) => {
    const ids = hits.filter((hit) => hit.kind === one.kind).map((hit) => hit.id);
    return ids.length ? [{ ...one, ids: JSON.stringify(ids) }] : [];
  });
  if (!asked.length) return hits.map(() => null);
  interface Row {
    id: string;
    item_id: string | null;
    title: string | null;
    url?: string | null;
    marked: number | null;
    text: string | null;
    page_kind?: string;
    page_id?: string | null;
  }
  const answers = await db.batch<Row>(
    asked.map(({ sql, ids, values }) => db.prepare(sql).bind(ids, userId, ...values)),
  );
  const rows = new Map<string, Row>();
  answers.forEach((answer, i) => {
    for (const row of answer.results) rows.set(`${asked[i]?.kind}:${row.id}`, row);
  });
  return hits.map((hit) => {
    const row = rows.get(`${hit.kind}:${hit.id}`);
    if (!row) return null;
    const title = row.title ?? row.url ?? "";
    const text = row.text ?? "";
    return {
      kind: hit.kind,
      id: hit.id,
      itemId: row.item_id,
      title,
      ...(row.page_kind ? { pageKind: row.page_kind } : {}),
      // A note on a page says which page it is on.
      ...(row.page_id ? { pageId: row.page_id } : {}),
      snippet:
        hit.kind === "item"
          ? itemSnippet(hit, title, text, q)
          : hit.kind === "page"
            ? pageSnippet(text, q)
            : snippet(text, q),
      marked: row.marked === 1,
    };
  });
}

/** An item's excerpt: the words around the match in its text, or else its summary. */
function itemSnippet(hit: Hit, title: string, summaryJson: string, q: string): string {
  // The excerpt around the match, even when the query's words are not in it as typed.
  if (hit.inBody) {
    const around = withoutTitle(hit.body ?? "", title);
    return snippet(around, q, around);
  }
  // Matched by its title or by meaning: the summary says more than the body's first words. The
  // full-text table is not asked for it, since it cannot be looked up by item (#265).
  const summary = summaryJson ? String(JSON.parse(summaryJson)) : "";
  return snippet("", q, withoutTitle(summary || (hit.body ?? ""), title));
}

/** An item's text without the title it opens with, which its result already shows (#499). */
export function withoutTitle(text: string, title: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const name = title.replace(/\s+/g, " ").trim();
  if (!name || !clean.toLowerCase().startsWith(name.toLowerCase())) return text;
  const rest = clean.slice(name.length);
  // Only a whole title, followed by a space, the end or a separator and a space: "Risograph" is
  // not taken off "Risographs are …", "C" off "C++ is …", nor "Node" off "Node.js".
  return /^(?:\s|$|[:.\-–—](?:\s|$))/.test(rest) ? rest.replace(/^[\s:.\-–—]+/, "") : text;
}

/**
 * A page's excerpt in plain words (#499): from its text without headings, or, when the query's
 * words are only in a heading, from its text with them.
 */
export function pageSnippet(body: string, q: string): string {
  const prose = plainWords(body, false);
  const words = tellingWords(q).map(stem);
  const lower = prose.toLowerCase();
  return words.some((w) => lower.includes(w))
    ? snippet(prose, q)
    : snippet(plainWords(body), q, prose.replace(/\s+/g, " ").trim());
}

/** About 200 characters of `text` around the first query word found, else its start or `fallback`. */
export function snippet(text: string, q: string, fallback = ""): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const words = tellingWords(q).map(stem);
  const lower = clean.toLowerCase();
  const at = words
    .map((w) => lower.indexOf(w))
    .filter((i) => i >= 0)
    .sort((a, b) => a - b)[0];
  if (at === undefined) {
    const base = fallback || clean;
    return base.length > 200 ? `${base.slice(0, 200)}…` : base;
  }
  const start = Math.max(0, at - 80);
  const end = Math.min(clean.length, at + 120);
  return `${start > 0 ? "…" : ""}${clean.slice(start, end)}${end < clean.length ? "…" : ""}`;
}

export type { VectorKind };
