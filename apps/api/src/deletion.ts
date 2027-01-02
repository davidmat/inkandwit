/**
 * Deleting items (decision 197). Deleting is the owner's own action, in two steps: an item is
 * first moved to Deleted (soft-deleted, with its highlights, notes and links), where it can be
 * restored; deleting it permanently from there removes its rows, its stored files in R2 and its
 * vectors. Agent roles and MCP clients never reach this module (decisions 35 and 44).
 */
import type { Item, SyncedEntity } from "@library/schema";
import { passingPrefix } from "./account-removal";
import { storeFlag } from "./agent/runtime";
import { changeRow, changeRows } from "./changes";
import { wordsAbout } from "./forget";
import { ITEM_COLUMNS, type ItemRow, parseCursor, rowItem, toItem } from "./library";
import { forgetCounted, passageCount } from "./passages";
import { unindexSql } from "./search-entries";
import { addStored } from "./storage";
import { registerOf } from "./store/database";
import { newId, now } from "./util";
import { deleteVectors, type VectorKind } from "./vectors";

/** Rows that go to Deleted with their item, so nothing of it shows on its own elsewhere. */
const CASCADE = ["highlights", "notes", "links", "concept_page_highlights"] as const;
type CascadeTable = (typeof CASCADE)[number];

const ENTITY: Record<CascadeTable, SyncedEntity | null> = {
  highlights: "highlight",
  notes: "note",
  links: "link",
  concept_page_highlights: null,
};

/** The R2 prefixes an item's stored objects live under (see `stages/`, `documents.ts`, `media.ts`). */
function objectPrefixes(userId: string, itemId: string): string[] {
  return [
    `snapshots/${userId}/${itemId}/`,
    `renditions/${userId}/${itemId}/`,
    `media/${userId}/${itemId}/`,
    `captures/${userId}/${itemId}/`,
    `incoming/${userId}/${itemId}.html`,
  ];
}

/**
 * What a restore's batch fails with when the item is no longer in Deleted: an overflow nothing else
 * in the batch can raise. A JSON error would not do, since a fault in stored data reads the same.
 */
const NOT_IN_DELETED = "abs(-9223372036854775808)";
export const restoredMeanwhile = (error: unknown) => String(error).includes("integer overflow");

/** How long one request to empty Deleted goes on, and the most items it takes (#875). */
const EMPTY_BUDGET_MS = 8_000;
const EMPTY_AT_ONCE = 50;

export class Deletion {
  constructor(
    private readonly db: D1Database,
    readonly userId: string,
  ) {}

  /** Items in Deleted, most recently deleted first, a page at a time; each says when it was. */
  async listDeleted(limit = 200, before?: string): Promise<{ items: Item[]; next: string | null }> {
    const [beforeAt, beforeId] = parseCursor(before);
    const { results } = await this.db
      .prepare(
        `SELECT ${ITEM_COLUMNS}, deleted_at FROM items WHERE user_id = ? AND deleted_at IS NOT NULL AND purging_at IS NULL
         AND (deleted_at < ? OR (deleted_at = ? AND id > ?)) ORDER BY deleted_at DESC, id LIMIT ?`,
      )
      .bind(this.userId, beforeAt, beforeAt, beforeId, limit + 1)
      .all<ItemRow & { deleted_at: number }>();
    const rows = results.slice(0, limit);
    const last = rows.at(-1);
    return {
      items: rows.map((row) => ({ ...toItem(row), deletedAt: row.deleted_at })),
      next: results.length > limit && last ? `${last.deleted_at}.${last.id}` : null,
    };
  }

  /**
   * Deletes for good what was deleted up to `upTo`, for as long as `budget` allows and at least
   * one item, and answers how many of them are left. Each item goes by itself (`purge`), so a
   * request that is cut off has lost nothing but the rest of its turn.
   */
  async empty(
    env: Pick<Env, "SNAPSHOTS" | "VECTORS">,
    upTo: number,
    budget = EMPTY_BUDGET_MS,
  ): Promise<number> {
    // One that is being deleted for good already is not waiting: the schedule finishes it.
    const waiting =
      "user_id = ? AND deleted_at IS NOT NULL AND deleted_at <= ? AND purging_at IS NULL";
    const { results } = await this.db
      .prepare(`SELECT id FROM items WHERE ${waiting} ORDER BY deleted_at DESC LIMIT ?`)
      .bind(this.userId, upTo, EMPTY_AT_ONCE)
      .all<{ id: string }>();
    const until = now() + budget;
    for (const { id } of results) {
      // One restored or deleted elsewhere meanwhile is left alone: `purge` looks again.
      await this.purge(env, id);
      if (now() >= until) break;
    }
    const left = await this.db
      .prepare(`SELECT COUNT(*) AS n FROM items WHERE ${waiting}`)
      .bind(this.userId, upTo)
      .first<{ n: number }>();
    return left?.n ?? 0;
  }

  private async deletedAt(itemId: string): Promise<number | null | "missing"> {
    const row = await this.db
      .prepare("SELECT deleted_at FROM items WHERE user_id = ? AND id = ?")
      .bind(this.userId, itemId)
      .first<{ deleted_at: number | null }>();
    return row ? row.deleted_at : "missing";
  }

  /**
   * The WHERE clause (and its values) choosing a cascade table's rows that belong to an item.
   * `stamp` narrows it to rows deleted at that time (`null`: rows not deleted).
   */
  private belonging(table: CascadeTable, itemId: string, stamp: number | null) {
    const deleted = stamp === null ? "deleted_at IS NULL" : "deleted_at = ?";
    const at = stamp === null ? [] : [stamp];
    const highlights = "SELECT id FROM highlights WHERE user_id = ? AND item_id = ?";
    switch (table) {
      case "highlights":
      case "notes":
        return {
          where: `user_id = ? AND item_id = ? AND ${deleted}`,
          values: [this.userId, itemId, ...at],
        };
      case "concept_page_highlights":
        return {
          where: `user_id = ? AND highlight_id IN (${highlights}) AND ${deleted}`,
          values: [this.userId, this.userId, itemId, ...at],
        };
      case "links":
        return {
          where: `user_id = ? AND ${deleted} AND (
            (source_type = 'item' AND source_id = ?) OR (target_type = 'item' AND target_id = ?)
            OR (source_type = 'highlight' AND source_id IN (${highlights}))
            OR (target_type = 'highlight' AND target_id IN (${highlights})))`,
          values: [this.userId, ...at, itemId, itemId, this.userId, itemId, this.userId, itemId],
        };
    }
  }

  /**
   * What moves an item to Deleted, and the item as it was; null when there is none to delete. The
   * caller runs the statements in one batch with what the Encyclopedia has to change for it, so
   * that either all of it is done or the item is still where it was (decision 1837).
   */
  async softDeletion(
    itemId: string,
  ): Promise<{ item: Item; statements: D1PreparedStatement[] } | null> {
    const row = await this.db
      .prepare(
        `SELECT ${ITEM_COLUMNS} FROM items WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
      )
      .bind(this.userId, itemId)
      .first<ItemRow>();
    if (!row) return null;
    const at = now();
    const statements: D1PreparedStatement[] = [];
    for (const table of CASCADE) {
      const { where, values } = this.belonging(table, itemId, null);
      const entity = ENTITY[table];
      // The change rows first: they select the rows before they are marked.
      if (entity)
        statements.push(
          this.db
            .prepare(
              `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
               SELECT ?, ?, id, 'delete', '{}', ? FROM ${table} WHERE ${where}`,
            )
            .bind(this.userId, entity, at, ...values),
        );
      statements.push(
        this.db.prepare(`UPDATE ${table} SET deleted_at = ? WHERE ${where}`).bind(at, ...values),
      );
    }
    statements.push(
      this.db
        .prepare("UPDATE items SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND id = ?")
        .bind(at, at, this.userId, itemId),
      changeRow(this.db, this.userId, "item", itemId, {}, "delete"),
      this.event("deleted", itemId, at),
    );
    return { item: toItem(row), statements };
  }

  /** Brings an item back from Deleted with what was deleted with it, and nothing of its pages. */
  async restore(itemId: string): Promise<Item | "missing" | "not deleted"> {
    const restoration = await this.restoration(itemId);
    if (typeof restoration === "string") return restoration;
    try {
      await this.db.batch(restoration.statements);
    } catch (error) {
      if (restoredMeanwhile(error)) return "not deleted";
      throw error;
    }
    return restoration.item;
  }

  /**
   * What brings an item back from Deleted, and the item as it will be. Like `softDeletion`, it is
   * run in one batch with the Encyclopedia's half. The batch fails, and changes nothing, when the
   * item was restored or deleted for good in between (`restoredMeanwhile`).
   */
  async restoration(
    itemId: string,
  ): Promise<{ item: Item; statements: D1PreparedStatement[] } | "missing" | "not deleted"> {
    const stamp = await this.deletedAt(itemId);
    if (stamp === "missing") return "missing";
    if (stamp === null) return "not deleted";
    const row = await this.db
      // One that is being deleted for good is in Deleted no more (decision 1516).
      .prepare(
        `SELECT ${ITEM_COLUMNS} FROM items WHERE user_id = ? AND id = ? AND purging_at IS NULL`,
      )
      .bind(this.userId, itemId)
      .first<ItemRow>();
    if (!row) return "missing";
    const at = now();
    const back = { ...row, deleted_at: null, updated_at: at };
    const { id: _id, ...itemFields } = rowItem(back);
    // The change log gets every restored row whole, as a client dropped it on the delete.
    const changes: Parameters<typeof changeRows>[2] = [
      { entity: "item", id: itemId, fields: itemFields },
    ];
    for (const table of CASCADE) {
      const entity = ENTITY[table];
      if (!entity) continue;
      const { where, values } = this.belonging(table, itemId, stamp);
      const { results } = await this.db
        .prepare(`SELECT * FROM ${table} WHERE ${where}`)
        .bind(...values)
        .all<Record<string, unknown> & { id: string }>();
      for (const found of results) changes.push({ entity, id: found.id, fields: rowFields(found) });
    }
    // Every statement after this one may take for granted that the item is in Deleted with the
    // stamp read above: when it is not, this one fails (an error SQLite raises only then) and
    // with it the batch, so a restore or purge that ran in between is not undone (#263).
    const statements: D1PreparedStatement[] = [
      this.db
        .prepare(
          `SELECT CASE WHEN EXISTS (SELECT 1 FROM items WHERE user_id = ? AND id = ? AND deleted_at = ? AND purging_at IS NULL)
             THEN 1 ELSE ${NOT_IN_DELETED} END AS there`,
        )
        .bind(this.userId, itemId, stamp),
    ];
    // Children were stamped with the item's time; restore those only, not ones deleted before.
    for (const table of [...CASCADE].reverse()) {
      const { where, values } = this.belonging(table, itemId, stamp);
      statements.push(
        this.db.prepare(`UPDATE ${table} SET deleted_at = NULL WHERE ${where}`).bind(...values),
      );
    }
    statements.push(
      this.event("restored", itemId, at),
      this.db
        .prepare("UPDATE items SET deleted_at = NULL, updated_at = ? WHERE user_id = ? AND id = ?")
        .bind(at, this.userId, itemId),
      ...changeRows(this.db, this.userId, changes),
    );
    return { item: toItem(back), statements };
  }

  /**
   * Deletes an item in Deleted for good: its vectors, its stored objects and its rows. The change
   * log keeps that it was deleted, but no longer what it held.
   *
   * In three steps, each safe to do again (decision 1516). The item is marked first: from then on
   * it cannot be restored and Deleted does not show it. What is outside the database goes next,
   * found through the rows, and the rows last, so that nothing is left that no row leads to. When
   * a step fails the item stays marked, which is "going": the schedule finishes it
   * (`finishPurges`), and so does asking again.
   */
  async purge(
    env: Pick<Env, "SNAPSHOTS" | "VECTORS">,
    itemId: string,
  ): Promise<"done" | "going" | "missing" | "not deleted"> {
    const stamp = await this.deletedAt(itemId);
    if (stamp === "missing") return "missing";
    if (stamp === null) return "not deleted";
    const marked = await this.db
      .prepare(
        "UPDATE items SET purging_at = COALESCE(purging_at, ?) WHERE user_id = ? AND id = ? AND deleted_at = ?",
      )
      .bind(now(), this.userId, itemId, stamp)
      .run();
    // Restored meanwhile (#263).
    if (!marked.meta.changes) return "not deleted";
    const u = this.userId;
    const ids = async (sql: string) =>
      (await this.db.prepare(sql).bind(u, itemId).all<{ id: string }>()).results.map((r) => r.id);
    const highlightIds = await ids("SELECT id FROM highlights WHERE user_id = ? AND item_id = ?");
    // The item's notes, and the owner's notes on its source page, which have no item (#261).
    const notesOf = `SELECT id FROM notes WHERE user_id = ?1 AND (item_id = ?2 OR (target_type = 'concept_page'
      AND target_id IN (SELECT id FROM pages WHERE user_id = ?1 AND item_id = ?2)))`;
    const noteIds = await ids(notesOf);

    try {
      await this.forgetOutside(env, itemId, [
        { kind: "item", id: itemId },
        ...highlightIds.map((id) => ({ kind: "highlight" as const, id })),
        ...noteIds.map((id) => ({ kind: "note" as const, id })),
      ]);
    } catch (error) {
      console.error("An item's vectors and files did not all go yet", error);
      return "going";
    }

    const at = now();
    // Every statement holds only while the item is still in Deleted with the stamp read above.
    const stillDeleted =
      "EXISTS (SELECT 1 FROM items WHERE user_id = ?1 AND id = ?2 AND deleted_at = ?4)";
    const highlights = "SELECT id FROM highlights WHERE user_id = ?1 AND item_id = ?2";
    const ofItem = "user_id = ?1 AND item_id = ?2";
    const sourcePage = "SELECT id FROM pages WHERE user_id = ?1 AND item_id = ?2";
    // Content-bearing change rows lose their fields; their entity ids stay, so replay still ends
    // with the rows deleted.
    const scrub = (entity: string, idsSql: string) =>
      this.db
        .prepare(
          `UPDATE changes SET fields = '{}' WHERE user_id = ?1 AND entity = '${entity}' AND entity_id IN (${idsSql}) AND ${stillDeleted}`,
        )
        .bind(u, itemId, at, stamp);
    const statements: D1PreparedStatement[] = [
      // What the activity log and the cards say about it, its highlights and its notes: each
      // quotes a title or a passage (milestone 20, criterion 3).
      ...wordsAbout(`SELECT ?2 UNION ${highlights} UNION ${notesOf}`, "?3").map((sql) =>
        this.db.prepare(`${sql} AND ${stillDeleted}`).bind(u, itemId, at, stamp),
      ),
      scrub("item", "SELECT ?2"),
      scrub("highlight", highlights),
      scrub("note", notesOf),
      scrub("snapshot", `SELECT id FROM snapshots WHERE ${ofItem}`),
      scrub("content", `SELECT id FROM contents WHERE ${ofItem}`),
      scrub("rendition", `SELECT id FROM renditions WHERE ${ofItem}`),
      scrub(
        "link",
        `SELECT id FROM links WHERE user_id = ?1 AND ((source_type = 'item' AND source_id = ?2) OR (target_type = 'item' AND target_id = ?2)
         OR (source_type = 'highlight' AND source_id IN (${highlights})) OR (target_type = 'highlight' AND target_id IN (${highlights})))`,
      ),
      // Rows that point at the item or its highlights from elsewhere keep themselves, without
      // the pointer; their change rows come first, while the rows still match.
      this.db
        .prepare(
          `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
           SELECT ?1, 'entry', id, 'upsert', json_object('itemId', NULL), ?3 FROM entries WHERE ${ofItem} AND ${stillDeleted}`,
        )
        .bind(u, itemId, at, stamp),
      this.db
        .prepare(`UPDATE entries SET item_id = NULL WHERE ${ofItem} AND ${stillDeleted}`)
        .bind(u, itemId, at, stamp),
      this.db
        .prepare(
          `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
           SELECT ?1, 'acquisition', id, 'upsert', json_object(
             'itemId', CASE WHEN item_id = ?2 THEN NULL ELSE item_id END,
             'highlightId', CASE WHEN highlight_id IN (${highlights}) THEN NULL ELSE highlight_id END), ?3
           FROM acquisitions WHERE user_id = ?1 AND (item_id = ?2 OR highlight_id IN (${highlights})) AND ${stillDeleted}`,
        )
        .bind(u, itemId, at, stamp),
      this.db
        .prepare(
          `UPDATE acquisitions SET item_id = CASE WHEN item_id = ?2 THEN NULL ELSE item_id END,
             highlight_id = CASE WHEN highlight_id IN (${highlights}) THEN NULL ELSE highlight_id END
           WHERE user_id = ?1 AND (item_id = ?2 OR highlight_id IN (${highlights})) AND ${stillDeleted}`,
        )
        .bind(u, itemId, at, stamp),
      scrub("page", sourcePage),
      ...[
        `DELETE FROM concept_page_highlights WHERE user_id = ?1 AND highlight_id IN (${highlights})`,
        // A highlight's recall schedule (decision 328) goes with it; its card then shows no answer.
        `DELETE FROM recall WHERE +user_id = ?1 AND highlight_id IN (${highlights})`,
        // The item's source page goes with it, and no revision of any page cites it any more
        // (the pages themselves were revised when the item was deleted, decision 224).
        `DELETE FROM page_comment_messages WHERE +user_id = ?1 AND comment_id IN (SELECT id FROM page_comments WHERE user_id = ?1 AND page_id IN (${sourcePage}))`,
        `DELETE FROM page_comments WHERE user_id = ?1 AND page_id IN (${sourcePage})`,
        `DELETE FROM page_links WHERE user_id = ?1 AND (source_page_id IN (${sourcePage}) OR target_page_id IN (${sourcePage}))`,
        `DELETE FROM page_citations WHERE user_id = ?1 AND (item_id = ?2 OR page_id IN (${sourcePage}))`,
        `DELETE FROM page_revisions WHERE +user_id = ?1 AND page_id IN (${sourcePage})`,
        `DELETE FROM encyclopedia_pending WHERE user_id = ?1 AND ((target_type = 'item' AND target_id = ?2) OR (target_type = 'page' AND target_id IN (${sourcePage})))`,
        // Before the source page goes: the notes on it are found through it.
        ...unindexSql(`user_id = ?1 AND kind = 'note' AND target_id IN (${notesOf})`),
        `DELETE FROM notes WHERE id IN (${notesOf})`,
        `DELETE FROM pages WHERE user_id = ?1 AND item_id = ?2`,
        `DELETE FROM links WHERE user_id = ?1 AND ((source_type = 'item' AND source_id = ?2) OR (target_type = 'item' AND target_id = ?2)
          OR (source_type = 'highlight' AND source_id IN (${highlights})) OR (target_type = 'highlight' AND target_id IN (${highlights})))`,
        ...unindexSql("user_id = ?1 AND item_id = ?2"),
        `DELETE FROM events WHERE user_id = ?1 AND ((target_type = 'item' AND target_id = ?2) OR (target_type = 'highlight' AND target_id IN (${highlights})))`,
        `DELETE FROM highlights WHERE ${ofItem}`,
        `DELETE FROM renditions WHERE ${ofItem}`,
        `DELETE FROM contents WHERE ${ofItem}`,
        `DELETE FROM snapshots WHERE ${ofItem}`,
        // `+`: by the item, and not by the index that holds all of the member's (#831).
        `DELETE FROM jobs WHERE +user_id = ?1 AND item_id = ?2`,
        `DELETE FROM reports WHERE ${ofItem}`,
        `DELETE FROM item_tags WHERE ${ofItem}`,
        `DELETE FROM item_topics WHERE ${ofItem}`,
        `DELETE FROM collection_items WHERE ${ofItem}`,
      ].map((sql) => this.db.prepare(`${sql} AND ${stillDeleted}`).bind(u, itemId, at, stamp)),
      // Last: what the rest checked goes with it.
      this.db
        .prepare("DELETE FROM items WHERE user_id = ?1 AND id = ?2 AND deleted_at = ?3")
        .bind(u, itemId, stamp),
    ];
    await this.db.batch(statements);
    return "done";
  }

  /** Deletes an item's vectors and stored objects. Doing it again is safe. */
  private async forgetOutside(
    env: Pick<Env, "SNAPSHOTS" | "VECTORS">,
    itemId: string,
    vectors: { kind: VectorKind; id: string }[],
  ): Promise<void> {
    for (let i = 0; i < vectors.length; i += 100)
      await deleteVectors(env.VECTORS, vectors.slice(i, i + 100));
    // The row is there still: it is all that tells how many vectors the text has.
    await forgetCounted(env.VECTORS, itemId, await passageCount(this.db, this.userId, itemId));
    // What the files held is taken off what the account stores as they go, so deleting makes
    // room at once and not at the next measurement (decision 870).
    let freed = 0;
    try {
      // A file that was being listened to never took any of that room.
      const passing = passingPrefix(this.userId, itemId);
      for (const prefix of [...objectPrefixes(this.userId, itemId), passing]) {
        if (!prefix.endsWith("/")) {
          freed += (await env.SNAPSHOTS.head(prefix))?.size ?? 0;
          await env.SNAPSHOTS.delete(prefix);
          continue;
        }
        let cursor: string | undefined;
        do {
          const listed = await env.SNAPSHOTS.list(cursor ? { prefix, cursor } : { prefix });
          if (listed.objects.length) await env.SNAPSHOTS.delete(listed.objects.map((o) => o.key));
          if (prefix !== passing) for (const object of listed.objects) freed += object.size;
          cursor = listed.truncated ? listed.cursor : undefined;
        } while (cursor);
      }
    } finally {
      // What went is gone either way: a count that could not be written waits for the measurement.
      await addStored(this.db, this.userId, -freed).catch(() => {});
    }
  }

  private event(kind: string, itemId: string, at: number): D1PreparedStatement {
    return this.db
      .prepare(
        "INSERT INTO events (id, user_id, kind, target_type, target_id, data, created_at) VALUES (?, ?, ?, 'item', ?, NULL, ?)",
      )
      .bind(newId(), this.userId, kind, itemId, at);
  }
}

/** A mark this old belongs to no request that is still at work. */
export const PURGE_LEFT_AFTER_MS = 5 * 60_000;
/** Items finished in one run. */
const PURGES = 20;

/**
 * Finishes what deleting for good began and did not end (decision 1516): part of the `retention`
 * step for the libraries in the database, and of a store's housekeeping for its own. `left` says
 * how many are still marked. One that fails keeps no other waiting.
 */
export async function finishPurges(
  env: Pick<Env, "DB" | "SNAPSHOTS" | "VECTORS">,
  at = now(),
): Promise<{ purged: number; left: number }> {
  const marked = "FROM items INDEXED BY items_purging WHERE purging_at IS NOT NULL";
  // By lot: in any order of their own, twenty that fail each time would hold up all the others.
  const { results } = await env.DB.prepare(
    `SELECT id, user_id ${marked} AND purging_at <= ? ORDER BY random() LIMIT ?`,
  )
    .bind(at - PURGE_LEFT_AFTER_MS, PURGES)
    .all<{ id: string; user_id: string }>();
  let purged = 0;
  for (const { id, user_id } of results) {
    try {
      // A library on its way into its store is not changed here: the mark goes with it (#560).
      if (registerOf(env.DB) === env.DB && (await storeFlag(env.DB, user_id)) !== "shared")
        continue;
      if ((await new Deletion(env.DB, user_id).purge(env, id)) === "done") purged++;
    } catch (error) {
      console.error("An item could not be deleted for good yet", error);
    }
  }
  const left = await env.DB.prepare(`SELECT COUNT(*) AS n ${marked}`).first<number>("n");
  return { purged, left: left ?? 0 };
}

const camel = (column: string) => column.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

function rowFields(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row)
      .filter(([c]) => c !== "user_id" && c !== "id" && c !== "deleted_at")
      .map(([c, v]) => [camel(c), v]),
  );
}
