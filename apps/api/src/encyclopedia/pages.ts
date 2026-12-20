/**
 * Reading the Encyclopedia (docs/product-spec.md, "The Encyclopedia"): pages, their kinds,
 * citations, links, revisions and the index the home shows. Writes are in `./actions.ts` (the
 * Librarian's, each with an activity record) and `./sources.ts` (source pages, written by the
 * pipeline without a model).
 */

import { contentText } from "@library/reader/text";
import type {
  Block,
  EncyclopediaIndex,
  HighlightKind,
  Item,
  Page,
  PageCitation,
  PageKind,
  PageLink,
  PageList,
  PageRevision,
  PageSummary,
  Shelf,
} from "@library/schema";
import { Highlights } from "../highlights";
import { ITEM_COLUMNS, type ItemRow, toItem } from "../library";
import { Comments } from "./comments";
import { asOfOf } from "./dates";
import { type CitationRef, refKey, type SourceText } from "./text";

export interface PageRow {
  id: string;
  kind: string;
  title: string;
  summary: string;
  body: string;
  revision: number;
  item_id: string | null;
  topic_id: string | null;
  status: "active" | "retired";
  merged_into: string | null;
  generated_at: number | null;
  checked_at: number | null;
  created_at: number;
  updated_at: number;
}

export const PAGE_COLUMNS =
  "id, kind, title, summary, body, revision, item_id, topic_id, status, merged_into, generated_at, checked_at, created_at, updated_at";

/** `PAGE_COLUMNS` read through an alias. */
export const pageColumns = (alias: string) =>
  PAGE_COLUMNS.split(", ")
    .map((c) => `${alias}.${c}`)
    .join(", ");

/**
 * SQL that is true when a page rests only on unread or Stacks items: it cites no highlight or
 * note, and every item it cites is unread on Reading or in the Stacks (decision 214).
 */
export const unreadOnlySql = (alias: string) => `(EXISTS (SELECT 1 FROM page_citations c0
    WHERE c0.page_id = ${alias}.id AND c0.revision = ${alias}.revision)
  AND NOT EXISTS (SELECT 1 FROM page_citations c1 LEFT JOIN items i1 ON i1.id = c1.item_id
    WHERE c1.page_id = ${alias}.id AND c1.revision = ${alias}.revision
      AND (c1.target_type <> 'item' OR i1.shelf IN ('done', 'reference') OR i1.progress <> 'unread')))`;

export function toSummary(row: PageRow & { unread_only?: number }): PageSummary {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    summary: row.summary,
    status: row.status,
    itemId: row.item_id,
    topicId: row.topic_id,
    revision: row.revision,
    unreadOnly: row.unread_only === 1,
    updatedAt: row.updated_at,
  };
}

/** How many of the latest revisions the home reads to find the pages changed latest. */
const RECENT_REVISIONS = 400;
/** How many changed pages the home lists. */
const RECENT_PAGES = 20;
/** "This week", for the count of a page's changes: the last seven days. */
export const RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The pages of a list of revisions (newest first), each once, in the order of their latest
 * revision: when that was and why, and how often and why the page changed since `since`.
 */
export function changedPages(
  revisions: { page_id: string; cause: PageRevision["cause"]; created_at: number }[],
  since: number,
): {
  pageId: string;
  cause: PageRevision["cause"];
  causes: PageRevision["cause"][];
  changes: number;
  changedAt: number;
}[] {
  const pages = new Map<
    string,
    {
      pageId: string;
      cause: PageRevision["cause"];
      causes: PageRevision["cause"][];
      changes: number;
      changedAt: number;
    }
  >();
  for (const revision of revisions) {
    let page = pages.get(revision.page_id);
    if (!page) {
      page = {
        pageId: revision.page_id,
        cause: revision.cause,
        causes: [],
        changes: 0,
        changedAt: revision.created_at,
      };
      pages.set(revision.page_id, page);
    }
    if (revision.created_at >= since) {
      page.changes += 1;
      if (!page.causes.includes(revision.cause)) page.causes.push(revision.cause);
    }
  }
  return [...pages.values()];
}

/**
 * The weight a source carries as evidence (decision 214 and the owner's answers of 08/12/2026):
 * the owner's highlights and notes first, then the key points of Done items, then Reference
 * items, then unread items and anything in the Stacks. Reading further raises an item's weight.
 */
export function evidenceWeight(
  kind: "highlight" | "note" | "item",
  item: { shelf: Shelf; progress: string },
): number {
  if (kind !== "item") return 1;
  if (item.shelf === "done") return 0.9;
  if (item.shelf === "reference") return 0.6;
  if (item.shelf === "stacks") return 0.3;
  return item.progress === "unread" ? 0.3 : 0.45;
}

export class Encyclopedia {
  constructor(
    private readonly db: D1Database,
    readonly userId: string,
  ) {}

  async row(id: string): Promise<PageRow | null> {
    return this.db
      .prepare(
        `SELECT ${PAGE_COLUMNS} FROM pages WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
      )
      .bind(this.userId, id)
      .first<PageRow>();
  }

  async sourcePageOf(itemId: string): Promise<PageRow | null> {
    return this.db
      .prepare(
        `SELECT ${PAGE_COLUMNS} FROM pages WHERE user_id = ? AND item_id = ? AND kind = 'source' AND deleted_at IS NULL`,
      )
      .bind(this.userId, itemId)
      .first<PageRow>();
  }

  async topicPageOf(topicId: string): Promise<PageRow | null> {
    return this.db
      .prepare(
        `SELECT ${PAGE_COLUMNS} FROM pages WHERE user_id = ? AND topic_id = ? AND deleted_at IS NULL`,
      )
      .bind(this.userId, topicId)
      .first<PageRow>();
  }

  async kinds(): Promise<PageKind[]> {
    const { results } = await this.db
      .prepare(
        `SELECT id, key, name, definition, added_by, status FROM page_kinds
         WHERE (user_id IS NULL OR user_id = ?) AND deleted_at IS NULL ORDER BY created_at, key`,
      )
      .bind(this.userId)
      .all<{
        id: string;
        key: string;
        name: string;
        definition: string;
        added_by: "seed" | "librarian";
        status: "active" | "retired";
      }>();
    return results.map((r) => ({
      id: r.id,
      key: r.key,
      name: r.name,
      definition: r.definition,
      addedBy: r.added_by,
      status: r.status,
    }));
  }

  /** A page as the owner sees it. Retired pages can still be read; deleted ones cannot. */
  async get(id: string): Promise<Page | null> {
    const row = await this.db
      .prepare(
        `SELECT ${pageColumns("p")}, ${unreadOnlySql("p")} AS unread_only FROM pages p
         WHERE p.user_id = ? AND p.id = ? AND p.deleted_at IS NULL`,
      )
      .bind(this.userId, id)
      .first<PageRow & { unread_only: number }>();
    if (!row) return null;
    const [citations, links, notes, comments, revisions, item, topicItems] = await Promise.all([
      this.citations(row.id, row.revision),
      this.links(row.id),
      new Highlights(this.db, this.userId).pageNotes(row.id),
      new Comments(this.db, this.userId).forPage(row.id, row.body),
      this.revisions(row.id),
      row.item_id ? this.item(row.item_id) : Promise.resolve(null),
      row.topic_id ? this.topicItems(row.topic_id) : Promise.resolve([]),
    ]);
    return {
      ...toSummary(row),
      body: row.body,
      citations,
      links,
      notes,
      comments,
      revisions,
      item,
      topicItems,
      mergedInto: row.merged_into,
      generatedAt: row.generated_at,
      createdAt: row.created_at,
    };
  }

  private async item(itemId: string): Promise<Item | null> {
    const row = await this.db
      .prepare(
        `SELECT ${ITEM_COLUMNS} FROM items WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
      )
      .bind(this.userId, itemId)
      .first<ItemRow>();
    return row ? toItem(row) : null;
  }

  private async topicItems(topicId: string): Promise<Item[]> {
    const columns = ITEM_COLUMNS.split(", ")
      .map((c) => `i.${c}`)
      .join(", ");
    const { results } = await this.db
      .prepare(
        `SELECT ${columns} FROM item_topics it JOIN items i ON i.id = it.item_id
         WHERE it.user_id = ? AND it.topic_id = ? AND it.deleted_at IS NULL AND i.deleted_at IS NULL
         ORDER BY i.created_at DESC LIMIT 100`,
      )
      .bind(this.userId, topicId)
      .all<ItemRow>();
    return results.map(toItem);
  }

  /** What a revision of a page cites, with what to show for each. */
  async citations(pageId: string, revision: number): Promise<PageCitation[]> {
    const { results } = await this.db
      .prepare(
        `SELECT c.target_type, c.target_id, c.item_id, i.title, i.url, i.shelf, i.published_on,
           i.created_at AS saved_at, n.created_at AS noted_at,
           h.quote AS quote, h.kind AS kind, h.moment AS moment, h.media_type AS media_type,
           h.description AS description, h.time_start AS time_start, h.time_end AS time_end, n.body AS note
         FROM page_citations c
         LEFT JOIN items i ON i.id = c.item_id AND i.deleted_at IS NULL
         LEFT JOIN highlights h ON c.target_type = 'highlight' AND h.id = c.target_id AND h.deleted_at IS NULL
         LEFT JOIN notes n ON c.target_type = 'note' AND n.id = c.target_id AND n.deleted_at IS NULL
         WHERE c.user_id = ? AND c.page_id = ? AND c.revision = ? ORDER BY c.created_at, c.id`,
      )
      .bind(this.userId, pageId, revision)
      .all<{
        target_type: "item" | "highlight" | "note";
        target_id: string;
        item_id: string | null;
        title: string | null;
        url: string | null;
        shelf: Shelf | null;
        published_on: string | null;
        saved_at: number | null;
        noted_at: number | null;
        quote: string | null;
        kind: HighlightKind | null;
        moment: number | null;
        media_type: string | null;
        description: string | null;
        time_start: number | null;
        time_end: number | null;
        note: string | null;
      }>();
    return results.map((r) => ({
      type: r.target_type,
      id: r.target_id,
      itemId: r.item_id,
      title: r.title?.trim() || r.url,
      quote: r.target_type === "highlight" ? r.quote : r.target_type === "note" ? r.note : null,
      shelf: r.shelf,
      asOf: asOfOf({ publishedOn: r.published_on, savedAt: r.saved_at, notedAt: r.noted_at }),
      // What a figure shows (decision 281): the capture, and where in the video it is.
      capture:
        r.target_type === "highlight" && r.kind && r.kind !== "text"
          ? {
              kind: r.kind,
              at: r.moment ?? r.time_start,
              hasMedia: r.media_type !== null,
              description: r.description,
            }
          : null,
    }));
  }

  async links(pageId: string): Promise<PageLink[]> {
    const { results } = await this.db
      .prepare(
        `SELECT l.id, l.source_page_id, l.target_page_id, l.explanation, r.key, r.name,
           o.id AS other_id, o.kind AS other_kind, o.title AS other_title
         FROM page_links l JOIN relation_types r ON r.id = l.relation_type_id
         JOIN pages o ON o.id = CASE WHEN l.source_page_id = ?2 THEN l.target_page_id ELSE l.source_page_id END
         WHERE l.user_id = ?1 AND l.deleted_at IS NULL AND (l.source_page_id = ?2 OR l.target_page_id = ?2)
           AND o.deleted_at IS NULL AND o.status = 'active'
         ORDER BY l.created_at`,
      )
      .bind(this.userId, pageId)
      .all<{
        id: string;
        source_page_id: string;
        explanation: string;
        key: string;
        name: string;
        other_id: string;
        other_kind: string;
        other_title: string;
      }>();
    return results.map((r) => ({
      id: r.id,
      relation: { key: r.key, name: r.name },
      direction: r.source_page_id === pageId ? "out" : "in",
      page: { id: r.other_id, kind: r.other_kind, title: r.other_title },
      explanation: r.explanation,
    }));
  }

  async revisions(pageId: string): Promise<PageRevision[]> {
    const { results } = await this.db
      .prepare(
        `SELECT revision, cause, activity_id, created_at FROM page_revisions
         WHERE user_id = ? AND page_id = ? ORDER BY revision DESC LIMIT 50`,
      )
      .bind(this.userId, pageId)
      .all<{
        revision: number;
        cause: PageRevision["cause"];
        activity_id: string | null;
        created_at: number;
      }>();
    return results.map((r) => ({
      revision: r.revision,
      cause: r.cause,
      activityId: r.activity_id,
      createdAt: r.created_at,
    }));
  }

  /** Active pages, most recently changed first; by kind, or filed under a Topic page. */
  async list(query: {
    kind?: string | undefined;
    topic?: string | undefined;
    limit: number;
    before?: string | undefined;
  }): Promise<PageList> {
    const [at, id] = query.before ? cursorParts(query.before) : [Number.MAX_SAFE_INTEGER, ""];
    const filters: string[] = [];
    const values: unknown[] = [];
    if (query.kind) {
      filters.push("AND p.kind = ?");
      values.push(query.kind);
    }
    if (query.topic) {
      filters.push(
        `AND p.id IN (SELECT l.source_page_id FROM page_links l JOIN relation_types r ON r.id = l.relation_type_id
          WHERE l.user_id = p.user_id AND l.target_page_id = ? AND r.key = 'part_of' AND l.deleted_at IS NULL)`,
      );
      values.push(query.topic);
    }
    const { results } = await this.db
      .prepare(
        `SELECT ${pageColumns("p")}, ${unreadOnlySql("p")} AS unread_only FROM pages p
         WHERE p.user_id = ? AND p.deleted_at IS NULL AND p.status = 'active' ${filters.join(" ")}
           AND (p.updated_at < ? OR (p.updated_at = ? AND p.id > ?))
         ORDER BY p.updated_at DESC, p.id LIMIT ?`,
      )
      .bind(this.userId, ...values, at, at, id, query.limit + 1)
      .all<PageRow & { unread_only: number }>();
    const pages = results.slice(0, query.limit).map(toSummary);
    const last = pages.at(-1);
    return {
      pages,
      next: results.length > query.limit && last ? `${last.updatedAt}.${last.id}` : null,
    };
  }

  /**
   * The home: pages counted by kind, Topic pages with the pages filed under them, and the latest
   * changes. Each part is a bounded query, so the index costs the same at 10,000 pages.
   */
  async index(): Promise<EncyclopediaIndex> {
    const [kinds, counts, topics, recent, total] = await Promise.all([
      this.kinds(),
      this.db
        .prepare(
          `SELECT kind, COUNT(*) AS n FROM pages WHERE user_id = ? AND deleted_at IS NULL AND status = 'active' GROUP BY kind`,
        )
        .bind(this.userId)
        .all<{ kind: string; n: number }>(),
      this.db
        .prepare(
          `SELECT ${pageColumns("p")}, 0 AS unread_only, COUNT(it.id) AS items FROM pages p
           LEFT JOIN item_topics it ON it.topic_id = p.topic_id AND it.deleted_at IS NULL
           WHERE p.user_id = ? AND p.kind = 'topic' AND p.deleted_at IS NULL AND p.status = 'active'
           GROUP BY p.id ORDER BY items DESC, p.title LIMIT 40`,
        )
        .bind(this.userId)
        .all<PageRow & { unread_only: number; items: number }>(),
      // The latest revisions as three small columns. They are grouped by page below, so that a
      // page the Librarian revised five times in a day is one entry of the home (decision 829).
      this.db
        .prepare(
          `SELECT page_id, cause, created_at FROM page_revisions
           WHERE user_id = ? ORDER BY created_at DESC LIMIT ${RECENT_REVISIONS}`,
        )
        .bind(this.userId)
        .all<{ page_id: string; cause: PageRevision["cause"]; created_at: number }>(),
      this.db
        .prepare(
          "SELECT COUNT(*) AS n FROM pages WHERE user_id = ? AND deleted_at IS NULL AND status = 'active'",
        )
        .bind(this.userId)
        .first<{ n: number }>(),
    ]);
    const count = new Map(counts.results.map((c) => [c.kind, c.n]));
    const changed = changedPages(recent.results, Date.now() - RECENT_WINDOW_MS);
    // A few more than are shown, for the ones whose page was deleted or retired since.
    const latest = changed.slice(0, RECENT_PAGES + 10);
    const changedRows = latest.length
      ? await this.db
          .prepare(
            `SELECT ${pageColumns("p")}, 0 AS unread_only FROM pages p
             WHERE p.user_id = ? AND p.deleted_at IS NULL AND p.status = 'active'
               AND p.id IN (${latest.map(() => "?").join(", ")})`,
          )
          .bind(this.userId, ...latest.map((c) => c.pageId))
          .all<PageRow & { unread_only: number }>()
      : { results: [] };
    const pageOf = new Map(changedRows.results.map((row) => [row.id, row]));
    const filed = topics.results.length
      ? await this.db
          .prepare(
            `SELECT l.target_page_id AS topic_page, ${pageColumns("p")}, 0 AS unread_only
             FROM page_links l JOIN relation_types r ON r.id = l.relation_type_id AND r.key = 'part_of'
             JOIN pages p ON p.id = l.source_page_id
             WHERE l.user_id = ? AND l.deleted_at IS NULL AND p.deleted_at IS NULL AND p.status = 'active'
               AND l.target_page_id IN (${topics.results.map(() => "?").join(", ")})
             ORDER BY p.updated_at DESC LIMIT 400`,
          )
          .bind(this.userId, ...topics.results.map((t) => t.id))
          .all<PageRow & { unread_only: number; topic_page: string }>()
      : { results: [] };
    return {
      kinds: kinds
        .filter((k) => k.status === "active" || count.has(k.key))
        .map((k) => ({ key: k.key, name: k.name, pages: count.get(k.key) ?? 0 })),
      topics: topics.results
        .map((t) => ({
          page: toSummary(t),
          items: t.items,
          pages: filed.results
            .filter((p) => p.topic_page === t.id)
            .slice(0, 12)
            .map(toSummary),
        }))
        // A Topic nothing is filed under yet has nothing to show on the home.
        .filter((t) => t.items > 0 || t.pages.length > 0),
      recent: latest
        .flatMap((c) => {
          const row = pageOf.get(c.pageId);
          return row
            ? [
                {
                  page: toSummary(row),
                  cause: c.cause,
                  causes: c.causes,
                  changes: c.changes,
                  createdAt: c.changedAt,
                },
              ]
            : [];
        })
        .slice(0, RECENT_PAGES),
      total: total?.n ?? 0,
    };
  }

  /**
   * Pages whose current revision cites any of these items, or their highlights and notes: the
   * pages new material about them touches, most citations first.
   */
  async pagesCiting(itemIds: string[], limit = 20): Promise<string[]> {
    if (!itemIds.length) return [];
    const { results } = await this.db
      .prepare(
        `SELECT c.page_id, COUNT(*) AS n FROM page_citations c JOIN pages p ON p.id = c.page_id AND p.revision = c.revision
         WHERE c.user_id = ? AND c.item_id IN (${itemIds.map(() => "?").join(", ")})
           AND p.deleted_at IS NULL AND p.status = 'active' AND p.kind <> 'source'
         GROUP BY c.page_id ORDER BY n DESC LIMIT ?`,
      )
      .bind(this.userId, ...itemIds, limit)
      .all<{ page_id: string }>();
    return results.map((r) => r.page_id);
  }

  /**
   * The sources a body may cite, looked up by the citations it names: items in the library, the
   * owner's highlights, and notes on items and highlights. Notes on pages are the owner's own
   * section and never a source (decision 213), so they resolve to nothing.
   */
  async resolve(refs: CitationRef[]): Promise<Map<string, SourceText & { itemId: string }>> {
    const out = new Map<string, SourceText & { itemId: string }>();
    for (const ref of refs) {
      if (ref.type === "item") {
        const row = await this.db
          .prepare(
            `SELECT i.id, i.title, i.url,
               (SELECT data FROM renditions r WHERE r.item_id = i.id AND r.kind = 'summary' AND r.deleted_at IS NULL) AS summary,
               (SELECT data FROM renditions r WHERE r.item_id = i.id AND r.kind = 'key_points' AND r.deleted_at IS NULL) AS points,
               (SELECT blocks FROM contents c WHERE c.item_id = i.id AND c.deleted_at IS NULL) AS blocks
             FROM items i WHERE i.user_id = ? AND i.id = ? AND i.deleted_at IS NULL`,
          )
          .bind(this.userId, ref.id)
          .first<{
            id: string;
            title: string | null;
            url: string;
            summary: string | null;
            points: string | null;
            blocks: string | null;
          }>();
        if (!row) continue;
        const parts = [row.title ?? "", row.url];
        if (row.summary) parts.push(JSON.parse(row.summary) as string);
        if (row.points) parts.push(...(JSON.parse(row.points) as string[]));
        if (row.blocks) parts.push(contentText(JSON.parse(row.blocks) as Block[]));
        const { results: quotes } = await this.db
          .prepare(
            "SELECT quote FROM highlights WHERE user_id = ? AND item_id = ? AND deleted_at IS NULL",
          )
          .bind(this.userId, ref.id)
          .all<{ quote: string }>();
        parts.push(...quotes.map((q) => q.quote));
        out.set(refKey(ref), { ref, text: parts.join("\n"), itemId: row.id });
      } else if (ref.type === "highlight") {
        const row = await this.db
          .prepare(
            `SELECT h.quote, h.item_id, h.kind, h.description FROM highlights h JOIN items i ON i.id = h.item_id
             WHERE h.user_id = ? AND h.id = ? AND h.deleted_at IS NULL AND i.deleted_at IS NULL`,
          )
          .bind(this.userId, ref.id)
          .first<{ quote: string; item_id: string; kind: string; description: string | null }>();
        if (row)
          out.set(refKey(ref), {
            ref,
            // A capture's quotes may come from the text with it or from its description.
            text: [row.quote, row.description].filter(Boolean).join("\n"),
            itemId: row.item_id,
            capture: row.kind !== "text",
          });
      } else {
        const row = await this.db
          .prepare(
            `SELECT n.body, n.item_id FROM notes n JOIN items i ON i.id = n.item_id
             WHERE n.user_id = ? AND n.id = ? AND n.deleted_at IS NULL AND i.deleted_at IS NULL
               AND n.target_type IN ('item', 'highlight')`,
          )
          .bind(this.userId, ref.id)
          .first<{ body: string; item_id: string }>();
        if (row) out.set(refKey(ref), { ref, text: row.body, itemId: row.item_id });
      }
    }
    return out;
  }
}

function cursorParts(cursor: string): [number, string] {
  const dot = cursor.indexOf(".");
  const at = Number(cursor.slice(0, dot));
  if (dot < 0 || !Number.isFinite(at)) throw new RangeError("invalid cursor");
  return [at, cursor.slice(dot + 1)];
}
