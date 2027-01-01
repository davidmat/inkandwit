/**
 * Search (docs/architecture.md, "Search"; decision 24): keyword matches from the D1 full-text
 * index and meaning-based matches from Vectorize, merged by reciprocal rank fusion, then filtered
 * by item type, Topic and Collection. Items, highlights, notes and Encyclopedia pages of every kind
 * are indexed.
 */
import { BudgetRefused, type Models } from "@library/ai";
import type { ItemType, SearchKind, SearchResponse, SearchResult } from "@library/schema";
import { plainWords } from "./encyclopedia/text";
import { reembedding } from "./reembed";
import { queryVectors, type VectorKind } from "./vectors";

/** Index bodies longer than this are cut: the full-text index does not need whole books. */
const MAX_BODY = 200_000;
/** Ranks from each list are fused with this constant (the usual value for reciprocal rank fusion). */
const RRF_K = 60;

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
    unindexStatement(db, userId, kind, targetId),
    db
      .prepare(
        "INSERT INTO search_index (title, body, user_id, kind, target_id, item_id) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .bind(title, body.slice(0, MAX_BODY), userId, kind, targetId, itemId ?? ""),
  ];
}

export function unindexStatement(
  db: D1Database,
  userId: string,
  kind: SearchKind,
  targetId: string,
): D1PreparedStatement {
  return db
    .prepare("DELETE FROM search_index WHERE user_id = ? AND kind = ? AND target_id = ?")
    .bind(userId, kind, targetId);
}

/** The statements that put a page's search entry in step with its current revision. */
export function reindexPageStatements(
  db: D1Database,
  userId: string,
  pageId: string,
): D1PreparedStatement[] {
  return [
    unindexStatement(db, userId, "page", pageId),
    db
      .prepare(
        `INSERT INTO search_index (title, body, user_id, kind, target_id, item_id)
         SELECT title, summary || char(10) || body, user_id, 'page', id, COALESCE(item_id, '') FROM pages
         WHERE user_id = ? AND id = ? AND deleted_at IS NULL AND status = 'active'`,
      )
      .bind(userId, pageId),
  ];
}

/** Adds text to an item's index entry (its summary, tags and Topics) without losing its body. */
export function appendToItemIndex(
  db: D1Database,
  userId: string,
  itemId: string,
  extra: string,
): D1PreparedStatement {
  return db
    .prepare(
      "UPDATE search_index SET body = body || ? WHERE user_id = ? AND kind = 'item' AND target_id = ?",
    )
    .bind(`\n\n${extra}`, userId, itemId);
}

/**
 * Turns what the owner typed into an FTS5 query: every word must match, as a prefix for the last
 * one, so search works while typing. Quotes and operators are not passed through.
 */
export function ftsQuery(q: string): string | null {
  const words = q.match(/[\p{L}\p{N}]+/gu) ?? [];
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
}

interface Hit {
  kind: SearchKind;
  id: string;
  /** For a keyword hit, the indexed words around the match: read with it, never by a scan (#265). */
  body?: string;
  /** The keyword match is in the body: `body` is the text around it. */
  inBody?: boolean;
}

/** Marks the start of a match in an FTS5 excerpt; removed before anything is shown. */
const MARK = "\u0002";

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
  const keyword = await keywordHits(db, userId, q, filters.kind, pool);
  let meaning: Hit[] = [];
  let usedMeaning = false;
  // While the library is re-embedded with a new model, old and new vectors cannot be compared.
  if (models && !(await reembedding(db, userId))) {
    try {
      const [vector] = await models.embed([q], "standard");
      if (vector) {
        meaning = (await queryVectors(vectors, userId, vector, 50))
          .filter((m) => m.score >= models.minSimilarity)
          .map((m) => ({
            kind: (m.kind === "concept_page" ? "page" : m.kind) as SearchKind,
            id: m.id,
          }))
          .filter((m) => !filters.kind || m.kind === filters.kind);
        usedMeaning = true;
      }
    } catch (error) {
      // While the Librarian rests, search goes by keyword (decisions 32 and 840).
      if (!(error instanceof BudgetRefused)) throw error;
    }
  }

  const fused = new Map<string, { hit: Hit; score: number; by: Set<"keyword" | "meaning"> }>();
  const add = (hits: Hit[], by: "keyword" | "meaning") =>
    hits.forEach((hit, rank) => {
      const key = `${hit.kind}:${hit.id}`;
      const entry = fused.get(key) ?? { hit, score: 0, by: new Set() };
      entry.score += 1 / (RRF_K + rank + 1);
      entry.by.add(by);
      fused.set(key, entry);
    });
  add(keyword, "keyword");
  add(meaning, "meaning");
  const ranked = [...fused.values()].sort((a, b) => b.score - a.score);

  const results: SearchResult[] = [];
  const marked = new Map<string, boolean>();
  const isMarked = async (itemId: string) => {
    let flag = marked.get(itemId);
    if (flag === undefined) {
      flag =
        (await db
          .prepare("SELECT 1 FROM items WHERE user_id = ? AND id = ? AND do_not_process = 1")
          .bind(userId, itemId)
          .first()) !== null;
      marked.set(itemId, flag);
    }
    return flag;
  };
  for (const entry of ranked) {
    if (results.length >= limit) break;
    const described = await describeHit(db, userId, entry.hit, q, filters);
    if (described && filters.skipWithheld && described.itemId && (await isMarked(described.itemId)))
      continue;
    if (described)
      results.push({
        ...described,
        matchedBy: [...entry.by].sort(),
        score: Number(entry.score.toFixed(6)),
      });
  }
  const itemIds = [...new Set(results.flatMap((r) => (r.itemId ? [r.itemId] : [])))];
  // With `skipWithheld`, no result is from a marked item: nothing to flag.
  if (itemIds.length && !filters.skipWithheld) {
    const { results: marked } = await db
      .prepare(
        // From the ids to the items, in that order (`CROSS JOIN`): asked as "id IN (...)", the
        // member's whole library is read to find them (issue #505).
        "SELECT i.id FROM json_each(?2) j CROSS JOIN items i ON i.id = j.value WHERE i.user_id = ?1 AND i.do_not_process = 1",
      )
      .bind(userId, JSON.stringify(itemIds))
      .all<{ id: string }>();
    const withheld = new Set(marked.map((m) => m.id));
    for (const r of results) if (r.itemId && withheld.has(r.itemId)) r.withheld = true;
  }
  return { results, meaning: usedMeaning };
}

export async function keywordHits(
  db: D1Database,
  userId: string,
  q: string,
  kind: SearchKind | undefined,
  limit: number,
): Promise<Hit[]> {
  const match = ftsQuery(q);
  if (!match) return [];
  const { results } = await db
    .prepare(
      // Entries of an item in Deleted (and its highlights and notes) stay indexed, so a restore
      // needs nothing, but never take a place in the results (#261). Only the words around the
      // match, not the whole article, are read for the snippet. The match is marked, so a hit in
      // the title alone (whose body excerpt is just its start) and one found through a stem or a
      // diacritic are told apart from a literal one.
      `SELECT kind, target_id, snippet(search_index, 1, '${MARK}', '', ' ', 48) AS body FROM search_index
       WHERE search_index MATCH ? AND user_id = ? ${kind ? "AND kind = ?" : ""}
         AND (item_id IS NULL OR item_id NOT IN (
           SELECT id FROM items WHERE user_id = ? AND deleted_at IS NOT NULL))
         -- Nor does an owner's note on the source page of an item in Deleted, which is indexed
         -- without the item (an empty item_id).
         AND NOT (kind = 'note' AND COALESCE(item_id, '') = '' AND target_id IN (
           SELECT n.id FROM notes n JOIN pages p ON p.user_id = n.user_id AND p.id = n.target_id
           JOIN items i ON i.user_id = p.user_id AND i.id = p.item_id
           WHERE n.user_id = ? AND n.target_type = 'concept_page' AND i.deleted_at IS NOT NULL))
       ORDER BY bm25(search_index, 5.0, 1.0) LIMIT ?`,
    )
    .bind(...[match, userId, ...(kind ? [kind] : []), userId, userId, limit])
    .all<{ kind: SearchKind; target_id: string; body: string }>();
  return results.map((row) => ({
    kind: row.kind,
    id: row.target_id,
    body: row.body.replaceAll(MARK, ""),
    inBody: row.body.includes(MARK),
  }));
}

/**
 * Looks a hit up in D1 (so deleted things and other users' things never show) and applies the
 * filters through the item it belongs to. An item filter leaves pages out.
 */
async function describeHit(
  db: D1Database,
  userId: string,
  hit: Hit,
  q: string,
  filters: SearchFilters,
): Promise<Omit<SearchResult, "matchedBy" | "score"> | null> {
  const itemFilter =
    filters.type ||
    filters.topic ||
    filters.collection ||
    filters.savedFrom !== undefined ||
    filters.savedBefore !== undefined;
  if (hit.kind === "page") {
    if (itemFilter) return null;
    const row = await db
      .prepare(
        "SELECT kind, title, summary, body, item_id FROM pages WHERE user_id = ? AND id = ? AND deleted_at IS NULL AND status = 'active'",
      )
      .bind(userId, hit.id)
      .first<{
        kind: string;
        title: string;
        summary: string;
        body: string;
        item_id: string | null;
      }>();
    if (!row) return null;
    return {
      kind: hit.kind,
      id: hit.id,
      itemId: row.item_id,
      title: row.title,
      pageKind: row.kind,
      snippet: pageSnippet(`${row.summary}\n${row.body}`, q),
    };
  }

  let itemId: string;
  let text = "";
  let fallback = "";
  if (hit.kind === "item") {
    itemId = hit.id;
  } else if (hit.kind === "highlight") {
    const row = await db
      .prepare(
        "SELECT item_id, quote FROM highlights WHERE user_id = ? AND id = ? AND deleted_at IS NULL",
      )
      .bind(userId, hit.id)
      .first<{ item_id: string; quote: string }>();
    if (!row) return null;
    itemId = row.item_id;
    text = row.quote;
  } else {
    const row = await db
      .prepare(
        "SELECT item_id, target_type, target_id, body FROM notes WHERE user_id = ? AND id = ? AND deleted_at IS NULL",
      )
      .bind(userId, hit.id)
      .first<{ item_id: string | null; target_type: string; target_id: string; body: string }>();
    if (!row) return null;
    if (!row.item_id) {
      if (itemFilter) return null;
      // A note on the source page of an item in Deleted is left out with the item.
      const page = await db
        .prepare(
          `SELECT p.title FROM pages p WHERE p.user_id = ? AND p.id = ? AND p.deleted_at IS NULL
           AND (p.item_id IS NULL OR NOT EXISTS (
             SELECT 1 FROM items i WHERE i.user_id = p.user_id AND i.id = p.item_id AND i.deleted_at IS NOT NULL))`,
        )
        .bind(userId, row.target_id)
        .first<{ title: string }>();
      if (!page) return null;
      return {
        kind: hit.kind,
        id: hit.id,
        itemId: null,
        title: page.title,
        snippet: snippet(row.body, q),
      };
    }
    itemId = row.item_id;
    text = row.body;
  }

  const conditions = ["i.user_id = ?", "i.id = ?", "i.deleted_at IS NULL"];
  const params: unknown[] = [userId, itemId];
  if (filters.type) {
    conditions.push("i.type = ?");
    params.push(filters.type);
  }
  if (filters.topic) {
    conditions.push(
      "EXISTS (SELECT 1 FROM item_topics t WHERE t.user_id = i.user_id AND t.item_id = i.id AND t.topic_id = ? AND t.deleted_at IS NULL)",
    );
    params.push(filters.topic);
  }
  if (filters.collection) {
    conditions.push(
      "EXISTS (SELECT 1 FROM collection_items c WHERE c.user_id = i.user_id AND c.item_id = i.id AND c.collection_id = ? AND c.deleted_at IS NULL)",
    );
    params.push(filters.collection);
  }
  if (filters.savedFrom !== undefined) {
    conditions.push("i.created_at >= ?");
    params.push(filters.savedFrom);
  }
  if (filters.savedBefore !== undefined) {
    conditions.push("i.created_at < ?");
    params.push(filters.savedBefore);
  }
  const item = await db
    .prepare(`SELECT i.title, i.url FROM items i WHERE ${conditions.join(" AND ")}`)
    .bind(...params)
    .first<{ title: string | null; url: string }>();
  if (!item) return null;
  if (hit.kind === "item") {
    const summary = await db
      .prepare(
        "SELECT data FROM renditions WHERE user_id = ? AND item_id = ? AND kind = 'summary' AND deleted_at IS NULL",
      )
      .bind(userId, itemId)
      .first<{ data: string }>();
    // The full-text table cannot be looked up by item without reading all of it (its ids are
    // unindexed), so a hit found by meaning alone shows the summary (#265).
    const summaryText = summary ? String(JSON.parse(summary.data)) : "";
    if (hit.inBody) {
      // The excerpt around the match, even when the query's words are not in it as typed.
      text = hit.body ?? "";
      fallback = text;
    } else {
      // Matched by its title or by meaning: the summary says more than the body's first words.
      text = "";
      fallback = summaryText || (hit.body ?? "");
    }
  }
  const title = item.title ?? item.url;
  return {
    kind: hit.kind,
    id: hit.id,
    itemId,
    title,
    snippet:
      hit.kind === "item"
        ? snippet(withoutTitle(text, title), q, withoutTitle(fallback, title))
        : snippet(text, q, fallback),
  };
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
  const words = (q.match(/[\p{L}\p{N}]+/gu) ?? []).map((w) => w.toLowerCase());
  const lower = prose.toLowerCase();
  return words.some((w) => lower.includes(w))
    ? snippet(prose, q)
    : snippet(plainWords(body), q, prose.replace(/\s+/g, " ").trim());
}

/** About 200 characters of `text` around the first query word found, else its start or `fallback`. */
export function snippet(text: string, q: string, fallback = ""): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const words = (q.match(/[\p{L}\p{N}]+/gu) ?? []).map((w) => w.toLowerCase());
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
