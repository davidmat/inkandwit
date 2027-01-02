/**
 * The sync change log (docs/architecture.md, "Sync"). Every mutation of a synced entity is written
 * together with its change row in one D1 batch, which D1 runs as a single transaction, so a client
 * that replays the log from cursor zero rebuilds exactly the server's state.
 */
import type { ChangePage, SyncedEntity } from "@library/schema";
import { now } from "./util";

/**
 * For a change row written right after the statement that makes the change, in the same batch:
 * written only when that statement changed a row. Unlike comparing a timestamp, it cannot be fooled
 * by another writer that set the same value in the same millisecond (#263).
 */
export const CHANGED_ROW = { sql: "changes() > 0", bind: [] as unknown[] };

/** A statement that records one mutation in the change log. */
export function changeRow(
  db: D1Database,
  userId: string,
  entity: SyncedEntity,
  entityId: string,
  fields: Record<string, unknown>,
  op: "upsert" | "delete" = "upsert",
  /** Write the row only when this condition holds when the statement runs (in its batch). */
  when?: { sql: string; bind: unknown[] },
): D1PreparedStatement {
  if (when)
    return db
      .prepare(
        `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
         SELECT ?, ?, ?, ?, ?, ? WHERE ${when.sql}`,
      )
      .bind(userId, entity, entityId, op, JSON.stringify(fields), now(), ...when.bind);
  return db
    .prepare(
      "INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(userId, entity, entityId, op, JSON.stringify(fields), now());
}

/**
 * A statement that records a row as it stands when the statement runs: for a mutation made in
 * SQL (a merge into stored JSON), whose result the Worker never held. `read` selects one row
 * with one column, `fields`, the JSON object to record; it runs in the batch, after the write.
 */
export function changeRowRead(
  db: D1Database,
  userId: string,
  entity: SyncedEntity,
  entityId: string,
  read: { sql: string; bind: unknown[] },
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
       SELECT ?, ?, ?, 'upsert', fields, ? FROM (${read.sql})`,
    )
    .bind(userId, entity, entityId, now(), ...read.bind);
}

/** Characters of rows one statement of `changeRows` carries; D1 takes two million bytes. */
const ROWS_CHARS = 400_000;

/**
 * Records many rows in few statements, in their order, so that a batch keeps within the number of
 * statements D1 runs for one request however many highlights an item has.
 */
export function changeRows(
  db: D1Database,
  userId: string,
  rows: { entity: SyncedEntity; id: string; fields: Record<string, unknown> }[],
): D1PreparedStatement[] {
  const groups: string[][] = [];
  let room = 0;
  for (const { entity, id, fields } of rows) {
    const row = JSON.stringify([entity, id, JSON.stringify(fields)]);
    if (row.length > room) {
      groups.push([]);
      room = ROWS_CHARS;
    }
    groups.at(-1)?.push(row);
    room -= row.length;
  }
  return groups.map((group) =>
    db
      .prepare(
        `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
         SELECT ?, value ->> 0, value ->> 1, 'upsert', value ->> 2, ? FROM json_each(?) ORDER BY key`,
      )
      .bind(userId, now(), `[${group.join(",")}]`),
  );
}

export async function changesSince(
  db: D1Database,
  userId: string,
  cursor: number,
  limit: number,
): Promise<ChangePage> {
  const { results } = await db
    .prepare(
      "SELECT cursor, entity, entity_id, op, fields, created_at FROM changes WHERE user_id = ? AND cursor > ? ORDER BY cursor LIMIT ?",
    )
    .bind(userId, cursor, limit + 1)
    .all<{
      cursor: number;
      entity: SyncedEntity;
      entity_id: string;
      op: "upsert" | "delete";
      fields: string;
      created_at: number;
    }>();
  const page = results.slice(0, limit);
  return {
    changes: page.map((row) => ({
      cursor: row.cursor,
      entity: row.entity,
      id: row.entity_id,
      op: row.op,
      fields: JSON.parse(row.fields) as Record<string, unknown>,
      at: row.created_at,
    })),
    cursor: page.at(-1)?.cursor ?? cursor,
    more: results.length > limit,
  };
}
