/**
 * Reading the knowledge layer: links, the relationship catalogue and Topics. The pipeline writes
 * them (enrichment.ts, connect.ts); the owner can dismiss a link. Encyclopedia pages are in
 * `./encyclopedia/`.
 */
import type { Item, Link, LinkEnd, LinkEndType, RelationType, Topic } from "@library/schema";
import { changeRow } from "./changes";
import { ITEM_COLUMNS, type ItemRow, toItem } from "./library";
import { now } from "./util";

/** Links stored before milestone 12 name pages 'concept_page', the value the table allows. */
type StoredEndType = "highlight" | "item" | "concept_page";

interface LinkRow {
  id: string;
  source_type: StoredEndType;
  source_id: string;
  target_type: StoredEndType;
  target_id: string;
  key: string;
  name: string;
  explanation: string;
  evidence: string;
  confidence: number;
  decided_by: "decision" | "generative" | "capture";
  dismissed_at: number | null;
  created_at: number;
}

export class Knowledge {
  constructor(
    private readonly db: D1Database,
    readonly userId: string,
  ) {}

  async relationTypes(): Promise<RelationType[]> {
    const { results } = await this.db
      .prepare(
        `SELECT id, key, name, definition, added_by, status FROM relation_types
         WHERE (user_id IS NULL OR user_id = ?) AND key <> 'links_to' ORDER BY created_at, key`,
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

  /**
   * Links touching any of the given ends, in either direction. Dismissed links are left out
   * unless asked for.
   */
  async links(
    ends: { type: LinkEndType; id: string }[],
    includeDismissed = false,
  ): Promise<Link[]> {
    if (!ends.length) return [];
    const stored = (type: LinkEndType): StoredEndType => (type === "page" ? "concept_page" : type);
    // One JSON list of [type, id] pairs, not four parameters per end: D1 allows 100 (#254). The
    // row values keep the match on the indexed columns (links_pair, links_target).
    const pairs = JSON.stringify(ends.map((e) => [stored(e.type), e.id]));
    const listed =
      "SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?1)";
    const match = `(l.source_type, l.source_id) IN (${listed}) OR (l.target_type, l.target_id) IN (${listed})`;
    const { results } = await this.db
      .prepare(
        `SELECT l.id, l.source_type, l.source_id, l.target_type, l.target_id, r.key, r.name, l.explanation,
           l.evidence, l.confidence, l.decided_by, l.dismissed_at, l.created_at
         FROM links l JOIN relation_types r ON r.id = l.relation_type_id
         WHERE l.user_id = ?2 AND l.deleted_at IS NULL ${includeDismissed ? "" : "AND l.dismissed_at IS NULL"}
           AND (${match})
         ORDER BY l.created_at DESC`,
      )
      .bind(pairs, this.userId)
      .all<LinkRow>();
    const links: Link[] = [];
    for (const row of results) {
      const [source, target] = await Promise.all([
        this.end(row.source_type, row.source_id),
        this.end(row.target_type, row.target_id),
      ]);
      // An end that was deleted since takes the link out of view.
      if (!source || !target) continue;
      links.push({
        id: row.id,
        source,
        target,
        relation: { key: row.key, name: row.name },
        explanation: row.explanation,
        evidence: JSON.parse(row.evidence) as Link["evidence"],
        confidence: row.confidence,
        decidedBy: row.decided_by,
        dismissed: row.dismissed_at !== null,
        createdAt: row.created_at,
      });
    }
    return links;
  }

  /** Links of an item: those of the item itself and of its highlights. */
  async itemLinks(itemId: string): Promise<Link[]> {
    const { results } = await this.db
      .prepare("SELECT id FROM highlights WHERE user_id = ? AND item_id = ? AND deleted_at IS NULL")
      .bind(this.userId, itemId)
      .all<{ id: string }>();
    return this.links([
      { type: "item", id: itemId },
      ...results.map((r) => ({ type: "highlight" as const, id: r.id })),
    ]);
  }

  private async end(stored: StoredEndType, id: string): Promise<LinkEnd | null> {
    const type: LinkEndType = stored === "concept_page" ? "page" : stored;
    if (type === "highlight") {
      const row = await this.db
        .prepare(
          `SELECT h.item_id, h.quote, i.title FROM highlights h JOIN items i ON i.id = h.item_id
           WHERE h.user_id = ? AND h.id = ? AND h.deleted_at IS NULL AND i.deleted_at IS NULL`,
        )
        .bind(this.userId, id)
        .first<{ item_id: string; quote: string; title: string | null }>();
      return row ? { type, id, itemId: row.item_id, title: row.title, quote: row.quote } : null;
    }
    if (type === "item") {
      const row = await this.db
        .prepare("SELECT title, url FROM items WHERE user_id = ? AND id = ? AND deleted_at IS NULL")
        .bind(this.userId, id)
        .first<{ title: string | null; url: string }>();
      return row ? { type, id, itemId: id, title: row.title ?? row.url, quote: "" } : null;
    }
    const row = await this.db
      .prepare(
        "SELECT title FROM pages WHERE user_id = ? AND id = ? AND deleted_at IS NULL AND status = 'active'",
      )
      .bind(this.userId, id)
      .first<{ title: string }>();
    return row ? { type, id, itemId: null, title: row.title, quote: "" } : null;
  }

  /** Dismisses a link, or brings it back. Dismissed links are kept so they are not proposed again. */
  async setDismissed(id: string, dismissed: boolean): Promise<boolean> {
    const at = now();
    const row = await this.db
      .prepare("SELECT id FROM links WHERE user_id = ? AND id = ? AND deleted_at IS NULL")
      .bind(this.userId, id)
      .first();
    if (!row) return false;
    await this.db.batch([
      this.db
        .prepare("UPDATE links SET dismissed_at = ?, updated_at = ? WHERE user_id = ? AND id = ?")
        .bind(dismissed ? at : null, at, this.userId, id),
      changeRow(this.db, this.userId, "link", id, { dismissed, updatedAt: at }),
      this.db
        .prepare(
          "INSERT INTO events (id, user_id, kind, target_type, target_id, created_at) VALUES (?, ?, ?, 'link', ?, ?)",
        )
        .bind(crypto.randomUUID(), this.userId, dismissed ? "dismissed" : "restored", id, at),
    ]);
    return true;
  }

  async topics(): Promise<(Topic & { items: number })[]> {
    const { results } = await this.db
      .prepare(
        `SELECT t.id, t.name, t.description, COUNT(i.id) AS items FROM topics t
         LEFT JOIN item_topics it ON it.topic_id = t.id AND it.deleted_at IS NULL
         LEFT JOIN items i ON i.id = it.item_id AND i.deleted_at IS NULL
         WHERE t.user_id = ? AND t.deleted_at IS NULL GROUP BY t.id ORDER BY items DESC, t.name`,
      )
      .bind(this.userId)
      .all<Topic & { items: number }>();
    return results;
  }

  async topicItems(topicId: string): Promise<{ topic: Topic; items: Item[] } | null> {
    const topic = await this.db
      .prepare(
        "SELECT id, name, description FROM topics WHERE user_id = ? AND id = ? AND deleted_at IS NULL",
      )
      .bind(this.userId, topicId)
      .first<Topic>();
    if (!topic) return null;
    const columns = ITEM_COLUMNS.split(", ")
      .map((c) => `i.${c}`)
      .join(", ");
    const { results } = await this.db
      .prepare(
        `SELECT ${columns} FROM item_topics it JOIN items i ON i.id = it.item_id
         WHERE it.user_id = ? AND it.topic_id = ? AND it.deleted_at IS NULL AND i.deleted_at IS NULL
         ORDER BY i.created_at DESC`,
      )
      .bind(this.userId, topicId)
      .all<ItemRow>();
    return { topic, items: results.map(toItem) };
  }
}
