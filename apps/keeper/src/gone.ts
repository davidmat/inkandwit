/**
 * What was deleted for good since a backup was made (decision 1078). A member who deletes a thing
 * for good is promised that it is gone, so a restore must not bring it back. The change log keeps
 * one line for each such thing, with its id and that it was deleted; the rows of an account that
 * went are found by the account not being there any more.
 *
 * The ids are in the keeper's own database while the restore runs, and nothing else about them.
 */
import type { Table } from "./schema";
import { quoted } from "./schema";

/** Rows that outlive what they point to: they lose the pointer, as in the API's `purge`. */
const KEEP_THEMSELVES: Record<string, string[]> = {
  entries: ["item_id"],
  acquisitions: ["item_id", "highlight_id"],
};

const ROWS = 2000;

const add = (keeper: D1Database, restore: string, ids: string[]) =>
  keeper
    .prepare("INSERT OR IGNORE INTO gone (restore_id, id) SELECT ?, value FROM json_each(?)")
    .bind(restore, JSON.stringify(ids))
    .run();
const remove = (keeper: D1Database, restore: string, ids: string[]) =>
  keeper
    .prepare("DELETE FROM gone WHERE restore_id = ? AND id IN (SELECT value FROM json_each(?))")
    .bind(restore, JSON.stringify(ids))
    .run();

/** Forgets the ids of a restore that is over, and of any that never ended. */
export async function forgetGone(keeper: D1Database, restore: string): Promise<void> {
  await keeper
    .prepare(
      `DELETE FROM gone WHERE restore_id = ? OR restore_id IN
         (SELECT id FROM restores WHERE finished_at IS NOT NULL)`,
    )
    .bind(restore)
    .run();
}

/** From the library itself: what its member deleted and is in none of its tables any more. */
export async function goneFromLibrary(
  keeper: D1Database,
  db: D1Database,
  tables: Table[],
  restore: string,
  member: string,
): Promise<void> {
  for (let after = ""; ; ) {
    // With MAX, SQLite takes the other columns from the row that has it: the last change.
    const { results } = await db
      .prepare(
        `SELECT entity_id AS id, op, MAX(cursor) FROM changes WHERE user_id = ? AND entity_id > ?
         GROUP BY entity_id ORDER BY entity_id LIMIT ${ROWS}`,
      )
      .bind(member, after)
      .all<{ id: string; op: string }>();
    if (!results.length) return;
    let ids = results.filter((r) => r.op === "delete").map((r) => r.id);
    for (const table of tables) {
      if (!ids.length) break;
      if (!hasId(table)) continue;
      const there = await db
        .prepare(
          `SELECT id FROM ${quoted(table.name)} WHERE id IN (SELECT value FROM json_each(?))`,
        )
        .bind(JSON.stringify(ids))
        .all<{ id: string }>();
      const found = new Set(there.results.map((r) => r.id));
      ids = ids.filter((id) => !found.has(id));
    }
    if (ids.length) await add(keeper, restore, ids);
    after = results.at(-1)?.id ?? "";
  }
}

const hasId = (table: Table) => table.columns.some((c) => c.name === "id");
const at = (table: Table, name: string) => table.columns.findIndex((c) => c.name === name) + 1;
const inParts = <T>(list: T[], size: number) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) =>
    list.slice(i * size, (i + 1) * size),
  );

/** From the change log of a newer backup, one part of it: the last change of a thing counts. */
export async function goneFromChanges(
  keeper: D1Database,
  restore: string,
  table: Table,
  lines: string[],
): Promise<void> {
  const last = new Map<string, boolean>();
  for (const line of lines) {
    const row = JSON.parse(line) as string[];
    last.set(row[at(table, "entity_id")] as string, row[at(table, "op")] === "delete");
  }
  const ids = [...last];
  for (const part of inParts(ids, ROWS)) {
    await remove(
      keeper,
      restore,
      part.filter(([, deleted]) => !deleted).map(([id]) => id),
    );
    await add(
      keeper,
      restore,
      part.filter(([, deleted]) => deleted).map(([id]) => id),
    );
  }
}

/** What a newer backup still holds is not gone: it is in Deleted, or can be undone. */
export async function stillThere(
  keeper: D1Database,
  restore: string,
  table: Table,
  lines: string[],
): Promise<void> {
  if (!hasId(table)) return;
  const ids = lines.map((line) => (JSON.parse(line) as string[])[at(table, "id")] as string);
  for (const part of inParts(ids, ROWS)) await remove(keeper, restore, part);
}

/** The accounts of a backup that a newer one no longer has. */
export async function accountsGone(
  keeper: D1Database,
  restore: string,
  table: Table,
  lines: string[],
  newer: Set<string>,
): Promise<void> {
  const ids = lines.map((line) => (JSON.parse(line) as string[])[at(table, "id")] as string);
  const gone = ids.filter((id) => !newer.has(id));
  if (gone.length) await add(keeper, restore, gone);
}

/** Leaves out the lines that are, or are about, something that is gone. */
export async function withoutGone(
  keeper: D1Database,
  restore: string,
  table: Table,
  lines: string[],
): Promise<string[]> {
  const { results } = await keeper
    .prepare("SELECT id FROM gone WHERE restore_id = ?")
    .bind(restore)
    .all<{ id: string }>();
  if (!results.length) return lines;
  const gone = new Set(results.map((r) => r.id));
  const loses = (KEEP_THEMSELVES[table.name] ?? []).map((name) => at(table, name));
  const kept: string[] = [];
  for (const line of lines) {
    const row = JSON.parse(line) as (string | number | null)[];
    let changed = false;
    for (const index of loses)
      if (gone.has(row[index] as string)) {
        row[index] = null;
        changed = true;
      }
    // Any column: a row's own id, the item it belongs to, the thing a line of a log is about.
    if (row.some((value, index) => index > 0 && typeof value === "string" && gone.has(value)))
      continue;
    kept.push(changed ? JSON.stringify(row) : line);
  }
  return kept;
}
