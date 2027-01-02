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
  PageDoubt,
  PageKind,
  PageLink,
  PageList,
  PageRevision,
  PageSummary,
  PageVersion,
  Shelf,
} from "@library/schema";
import { PAGE_OPENED } from "../groups";
import { Highlights } from "../highlights";
import { ITEM_COLUMNS, type ItemRow, toItem } from "../library";
import { titleQuery } from "../search";
import { newId, now } from "../util";
import { Comments } from "./comments";
import { asOfOf } from "./dates";
import {
  type CitationRef,
  type CitedSource,
  citationsIn,
  doubtsOf,
  LOOKS_PER_DOUBT,
  normalise,
  openDoubts,
  refKey,
  sentencesOf,
  withoutSources,
} from "./text";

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
 * SQL that is true when a page rests only on unread or archived items: it cites no highlight or
 * note, and every item it cites is unread on Reading or in the Archive (decision 214).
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

/** How many changed pages the home lists. */
const RECENT_PAGES = 20;
/** "This week", for the count of a page's changes: the last seven days. */
export const RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The weight a source carries as evidence (decision 214 and the owner's answers of 08/12/2026):
 * the owner's highlights and notes first, then the key points of items marked as read, then Reference
 * items, then unread items and anything in the Archive. Reading further raises an item's weight.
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

  /** The owner opened the page; once a day is enough to know it. False when it is not there. */
  async recordOpened(id: string, at = now()): Promise<boolean> {
    if (!(await this.row(id))) return false;
    await this.db
      .prepare(
        `INSERT INTO events (id, user_id, kind, target_type, target_id, created_at)
         SELECT ?1, ?2, '${PAGE_OPENED}', 'page', ?3, ?4 WHERE NOT EXISTS (SELECT 1 FROM events
           WHERE user_id = ?2 AND kind = '${PAGE_OPENED}' AND created_at >= ?5 AND target_id = ?3)`,
      )
      .bind(newId(), this.userId, id, at, at - (at % 86_400_000))
      .run();
    return true;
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
    const [citations, doubts, links, notes, comments, revisions, item, topicItems, into] =
      await Promise.all([
        this.citations(row.id, row.revision),
        this.doubts(row.id, row.revision),
        this.links(row.id),
        new Highlights(this.db, this.userId).pageNotes(row.id),
        new Comments(this.db, this.userId).forPage(row.id, row.body),
        this.revisions(row.id),
        row.item_id ? this.item(row.item_id) : Promise.resolve(null),
        row.topic_id ? this.topicItems(row.topic_id) : Promise.resolve([]),
        row.merged_into ? this.row(row.merged_into) : Promise.resolve(null),
      ]);
    return {
      ...toSummary(row),
      body: row.body,
      citations,
      doubts,
      links,
      notes,
      comments,
      revisions,
      item,
      topicItems,
      mergedInto: row.merged_into,
      mergedIntoTitle: into?.title ?? null,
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

  /** The sentences of a revision that are still to be checked against their sources. */
  private async doubts(pageId: string, revision: number): Promise<PageDoubt[] | null> {
    const row = await this.db
      .prepare(
        "SELECT doubts FROM page_revisions WHERE user_id = ? AND page_id = ? AND revision = ?",
      )
      .bind(this.userId, pageId, revision)
      .first<{ doubts: string | null }>();
    if (!row?.doubts) return null;
    return openDoubts(doubtsOf(row.doubts)).map(({ sentence, why }) => ({ sentence, why }));
  }

  /** What a revision of a page cites, with what to show for each. */
  async citations(pageId: string, revision: number): Promise<PageCitation[]> {
    const { results } = await this.db
      .prepare(
        `SELECT c.target_type, c.target_id, c.item_id, c.passages, i.title, i.url, i.shelf, i.published_on,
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
        passages: string | null;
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
      // Nothing of an item in Deleted is shown, and its address is what says it is not.
      passages:
        r.passages && r.url !== null ? (JSON.parse(r.passages) as PageCitation["passages"]) : [],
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
        `SELECT r.revision, r.cause, r.activity_id, r.created_at, a.reason, a.undone_at FROM page_revisions r
         LEFT JOIN activities a ON a.id = r.activity_id AND a.user_id = r.user_id
         WHERE r.user_id = ? AND r.page_id = ? ORDER BY r.revision DESC LIMIT 50`,
      )
      .bind(this.userId, pageId)
      .all<{
        revision: number;
        cause: PageRevision["cause"];
        activity_id: string | null;
        created_at: number;
        reason: string | null;
        undone_at: number | null;
      }>();
    return results.map((r) => ({
      revision: r.revision,
      cause: r.cause,
      activityId: r.activity_id,
      reason: r.reason,
      undone: r.undone_at !== null,
      createdAt: r.created_at,
    }));
  }

  /**
   * What a version's body says, without the sentences that rest on something deleted since: an
   * item in Deleted or gone for good, a highlight or note that was taken away.
   */
  private async standing(pageId: string, revision: number, body: string) {
    const { results } = await this.db
      .prepare(
        `SELECT c.target_type || ':' || c.target_id AS source FROM page_citations c
         JOIN items i ON i.id = c.item_id AND i.deleted_at IS NULL
         LEFT JOIN highlights h ON c.target_type = 'highlight' AND h.id = c.target_id AND h.deleted_at IS NULL
         LEFT JOIN notes n ON c.target_type = 'note' AND n.id = c.target_id AND n.deleted_at IS NULL
         WHERE c.user_id = ? AND c.page_id = ? AND c.revision = ?
           AND (c.target_type = 'item' OR h.id IS NOT NULL OR n.id IS NOT NULL)`,
      )
      .bind(this.userId, pageId, revision)
      .all<{ source: string }>();
    const there = new Set(results.map((r) => r.source));
    const gone = new Set(
      citationsIn(body)
        .map(refKey)
        .filter((key) => !there.has(key)),
    );
    return { body: gone.size ? withoutSources(body, gone) : body, withheld: gone.size > 0 };
  }

  /** One kept version of a page (decision 1839): what it said, and what it changed. */
  async version(pageId: string, revision: number): Promise<PageVersion | null> {
    const page = await this.row(pageId);
    if (!page) return null;
    const { results } = await this.db
      .prepare(
        `SELECT r.revision, r.title, r.summary, r.body, r.cause, r.activity_id, r.created_at, a.reason
         FROM page_revisions r LEFT JOIN activities a ON a.id = r.activity_id AND a.user_id = r.user_id
         WHERE r.user_id = ? AND r.page_id = ? AND r.revision <= ? ORDER BY r.revision DESC LIMIT 2`,
      )
      .bind(this.userId, pageId, revision)
      .all<{
        revision: number;
        title: string;
        summary: string;
        body: string;
        cause: PageRevision["cause"];
        activity_id: string | null;
        created_at: number;
        reason: string | null;
      }>();
    const [row, before] = results;
    if (row?.revision !== revision) return null;
    const [now, then, citations] = await Promise.all([
      this.standing(pageId, revision, row.body),
      before ? this.standing(pageId, before.revision, before.body) : { body: "", withheld: false },
      this.citations(pageId, revision),
    ]);
    const cited = new Set(citationsIn(now.body).map(refKey));
    const [said, had] = [now.body, then.body].map((body) =>
      sentencesOf(body).map((s) => s.text),
    ) as [string[], string[]];
    const kept = (list: string[]) => new Set(list.map(normalise));
    const [saidThen, saidNow] = [kept(had), kept(said)];
    return {
      pageId,
      revision,
      cause: row.cause,
      activityId: row.activity_id,
      reason: row.reason,
      createdAt: row.created_at,
      title: row.title,
      summary: row.summary,
      body: now.body,
      withheld: now.withheld,
      citations: citations.filter((c) => cited.has(`${c.type}:${c.id}`)),
      added: said.filter((text) => !saidThen.has(normalise(text))),
      removed: had.filter((text) => !saidNow.has(normalise(text))),
      current: page.revision === revision,
    };
  }

  /** Active pages, most recently changed first; by kind, filed under a Topic page, or a Topic's own. */
  async list(query: {
    kind?: string | undefined;
    topic?: string | undefined;
    doubted?: "1" | undefined;
    topicId?: string | undefined;
    q?: string | undefined;
    limit: number;
    before?: string | undefined;
  }): Promise<PageList> {
    if (query.q?.trim()) return this.named(query.q, query.kind, query.limit);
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
    if (query.doubted)
      // Through the index of the revisions that have any, which are few.
      filters.push(
        `AND p.id IN (SELECT r.page_id FROM page_revisions r INDEXED BY page_revisions_doubted
           JOIN pages o ON o.id = r.page_id AND o.revision = r.revision
           WHERE r.user_id = p.user_id AND r.doubts IS NOT NULL AND r.doubts <> '[]'
             AND EXISTS (SELECT 1 FROM json_each(r.doubts) d
               WHERE json_extract(d.value, '$.looked') < ${LOOKS_PER_DOUBT}))`,
      );
    if (query.topicId) {
      filters.push("AND p.topic_id = ?");
      values.push(query.topicId);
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
   * Active pages whose name holds every word typed, each from its start, found in the search index
   * (#932): a source page is there under its item, every other page as itself.
   */
  private async named(q: string, kind: string | undefined, limit: number): Promise<PageList> {
    const match = titleQuery(q);
    if (!match) return { pages: [], next: null };
    const begins = q.trim().replace(/\s+/g, " ").toLowerCase();
    const { results } = await this.db
      .prepare(
        `SELECT ${pageColumns("p")}, ${unreadOnlySql("p")} AS unread_only FROM (
           SELECT target_id AS id FROM search_index
           WHERE search_index MATCH ?1 AND user_id = ?2 AND kind = 'page'
           UNION
           SELECT o.id FROM search_index s CROSS JOIN pages o
             ON o.user_id = s.user_id AND o.item_id = s.target_id AND o.deleted_at IS NULL
           WHERE s.search_index MATCH ?1 AND s.user_id = ?2 AND s.kind = 'item'
         ) f CROSS JOIN pages p ON p.id = f.id
         WHERE p.user_id = ?2 AND p.deleted_at IS NULL AND p.status = 'active'
           AND (?3 IS NULL OR p.kind = ?3)
         ORDER BY lower(substr(p.title, 1, length(?4))) = ?4 DESC, p.updated_at DESC, p.id LIMIT ?5`,
      )
      .bind(match, this.userId, kind ?? null, begins, limit)
      .all<PageRow & { unread_only: number }>();
    return { pages: results.map(toSummary), next: null };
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
      // The pages changed latest, each once (decision 829): the pages last written to, read in
      // that order through `pages_user_updated`, each with why and when its current revision was
      // written. However often the Librarian revises one page, it is one row here and leaves the
      // others their place.
      this.db
        .prepare(
          `SELECT ${pageColumns("p")}, 0 AS unread_only, r.cause, r.created_at AS changed_at
           FROM pages p
           JOIN page_revisions r ON r.user_id = p.user_id AND r.page_id = p.id AND r.revision = p.revision
           WHERE p.user_id = ? AND p.deleted_at IS NULL AND p.status = 'active'
           ORDER BY p.updated_at DESC, p.id LIMIT ${RECENT_PAGES}`,
        )
        .bind(this.userId)
        .all<PageRow & { unread_only: number; cause: PageRevision["cause"]; changed_at: number }>(),
      this.db
        .prepare(
          "SELECT COUNT(*) AS n FROM pages WHERE user_id = ? AND deleted_at IS NULL AND status = 'active'",
        )
        .bind(this.userId)
        .first<{ n: number }>(),
    ]);
    const count = new Map(counts.results.map((c) => [c.kind, c.n]));
    // How often and why each of those pages changed this week: every revision of the week is
    // counted, grouped by its cause, the cause of the newest revision first.
    const changes = recent.results.length
      ? await this.db
          .prepare(
            `SELECT page_id, cause, COUNT(*) AS n FROM page_revisions
             WHERE user_id = ? AND created_at >= ?
               AND page_id IN (${recent.results.map(() => "?").join(", ")})
             GROUP BY page_id, cause ORDER BY MAX(revision) DESC`,
          )
          .bind(this.userId, Date.now() - RECENT_WINDOW_MS, ...recent.results.map((row) => row.id))
          .all<{ page_id: string; cause: PageRevision["cause"]; n: number }>()
      : { results: [] };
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
      recent: recent.results
        .map((row) => {
          const week = changes.results.filter((c) => c.page_id === row.id);
          return {
            page: toSummary(row),
            cause: row.cause,
            causes: week.map((c) => c.cause),
            changes: week.reduce((sum, c) => sum + c.n, 0),
            createdAt: row.changed_at,
          };
        })
        // By when the text last changed, which is the day the home says.
        .sort((a, b) => b.createdAt - a.createdAt),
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
   * section and never a source (decision 213), so they resolve to nothing. What a source says and
   * what was written about it are kept apart (decision 1830). One statement for each kind of source,
   * however many a body cites; the texts of items come a few at a time, since a book's is large.
   */
  async resolve(refs: CitationRef[]): Promise<Map<string, CitedSource>> {
    const out = new Map<string, CitedSource>();
    const ids = (type: CitationRef["type"]) => [
      ...new Set(refs.filter((r) => r.type === type).map((r) => r.id)),
    ];
    const items = ids("item");
    const highlights = ids("highlight");
    const notes = ids("note");
    // An item's own id may be cited from another member's page: every statement asks for the
    // member's own rows, and what is not theirs is not found.
    const found = new Map<
      string,
      { title: string | null; url: string; known: string; about: string[]; text: string[] }
    >();
    const jobs: Promise<void>[] = [];
    if (items.length)
      jobs.push(
        (async () => {
          const [rows, quotes] = await this.db.batch<Record<string, unknown>>([
            this.db
              .prepare(
                `SELECT i.id, i.title, i.url, i.published_on, i.created_at,
                   (SELECT data FROM renditions r WHERE r.item_id = i.id AND r.kind = 'summary' AND r.deleted_at IS NULL) AS summary,
                   (SELECT data FROM renditions r WHERE r.item_id = i.id AND r.kind = 'key_points' AND r.deleted_at IS NULL) AS points
                 FROM json_each(?) j CROSS JOIN items i ON i.id = j.value
                 WHERE i.user_id = ? AND i.deleted_at IS NULL`,
              )
              .bind(JSON.stringify(items), this.userId),
            this.db
              .prepare(
                `SELECT h.item_id, h.quote FROM json_each(?) j CROSS JOIN highlights h ON h.item_id = j.value
                 WHERE h.user_id = ? AND h.deleted_at IS NULL`,
              )
              .bind(JSON.stringify(items), this.userId),
          ]);
          for (const row of (rows?.results ?? []) as unknown as {
            id: string;
            title: string | null;
            url: string;
            published_on: string | null;
            created_at: number;
            summary: string | null;
            points: string | null;
          }[])
            found.set(row.id, {
              title: row.title,
              url: row.url,
              known: `${row.title ?? ""}\n${daysKnown(row.published_on, row.created_at)}`,
              about: [
                ...(row.summary ? [JSON.parse(row.summary) as string] : []),
                ...(row.points ? (JSON.parse(row.points) as string[]) : []),
              ],
              text: [],
            });
          for (const row of (quotes?.results ?? []) as unknown as {
            item_id: string;
            quote: string;
          }[])
            found.get(row.item_id)?.text.push(row.quote);
          for (let i = 0; i < items.length; i += TEXTS_AT_ONCE) {
            const { results } = await this.db
              .prepare(
                `SELECT c.item_id, c.blocks FROM json_each(?) j CROSS JOIN contents c ON c.item_id = j.value
                 WHERE c.user_id = ? AND c.deleted_at IS NULL`,
              )
              .bind(JSON.stringify(items.slice(i, i + TEXTS_AT_ONCE)), this.userId)
              .all<{ item_id: string; blocks: string }>();
            for (const row of results) {
              const item = found.get(row.item_id);
              if (!item) continue;
              const blocks = JSON.parse(row.blocks) as Block[];
              item.text.unshift(contentText(blocks));
              // What a model wrote of its pictures is about the source, and not its words.
              item.about.push(...picturesDescribed(blocks));
            }
          }
          for (const [id, item] of found) {
            const ref = { type: "item" as const, id };
            out.set(refKey(ref), {
              ref,
              text: [item.title ?? "", item.url, ...item.text].join("\n"),
              about: item.about.join("\n"),
              known: item.known,
              itemId: id,
            });
          }
        })(),
      );
    if (highlights.length)
      jobs.push(
        (async () => {
          const { results } = await this.db
            .prepare(
              `SELECT h.id, h.quote, h.item_id, h.kind, h.description, i.title, i.published_on, i.created_at
               FROM json_each(?) j CROSS JOIN highlights h ON h.id = j.value JOIN items i ON i.id = h.item_id
               WHERE h.user_id = ? AND h.deleted_at IS NULL AND i.deleted_at IS NULL`,
            )
            .bind(JSON.stringify(highlights), this.userId)
            .all<{
              id: string;
              quote: string;
              item_id: string;
              kind: string;
              description: string | null;
              title: string | null;
              published_on: string | null;
              created_at: number;
            }>();
          for (const row of results) {
            const ref = { type: "highlight" as const, id: row.id };
            out.set(refKey(ref), {
              ref,
              // A capture's quotes may come from the text with it or from its description.
              text: [row.quote, row.description].filter(Boolean).join("\n"),
              known: `${row.title ?? ""}\n${daysKnown(row.published_on, row.created_at)}`,
              itemId: row.item_id,
              capture: row.kind !== "text",
            });
          }
        })(),
      );
    if (notes.length)
      jobs.push(
        (async () => {
          const { results } = await this.db
            .prepare(
              `SELECT n.id, n.body, n.item_id, n.created_at, i.title, i.published_on
               FROM json_each(?) j CROSS JOIN notes n ON n.id = j.value JOIN items i ON i.id = n.item_id
               WHERE n.user_id = ? AND n.deleted_at IS NULL AND i.deleted_at IS NULL
                 AND n.target_type IN ('item', 'highlight')`,
            )
            .bind(JSON.stringify(notes), this.userId)
            .all<{
              id: string;
              body: string;
              item_id: string;
              created_at: number;
              title: string | null;
              published_on: string | null;
            }>();
          for (const row of results) {
            const ref = { type: "note" as const, id: row.id };
            out.set(refKey(ref), {
              ref,
              text: row.body,
              known: `${row.title ?? ""}\n${daysKnown(row.published_on, row.created_at)}`,
              itemId: row.item_id,
            });
          }
        })(),
      );
    await Promise.all(jobs);
    return out;
  }
}

/** Texts of items read at once by `resolve`. */
const TEXTS_AT_ONCE = 10;

/** The days a page may date a claim of a source by (decision 327), as figures it gives. */
const daysKnown = (published: string | null, saved: number) =>
  `${published ?? ""} ${new Date(saved).toISOString().slice(0, 10)}`;

/** What a model wrote of a text's pictures (decision 1065), wherever they are in it. */
function picturesDescribed(blocks: Block[]): string[] {
  return blocks.flatMap((block) =>
    block.type === "image"
      ? (block.description ?? [])
      : block.type === "quote"
        ? picturesDescribed(block.blocks)
        : block.type === "list"
          ? block.items.flatMap(picturesDescribed)
          : [],
  );
}

function cursorParts(cursor: string): [number, string] {
  const dot = cursor.indexOf(".");
  const at = Number(cursor.slice(0, dot));
  if (dot < 0 || !Number.isFinite(at)) throw new RangeError("invalid cursor");
  return [at, cursor.slice(dot + 1)];
}
