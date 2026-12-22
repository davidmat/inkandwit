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
/** Tables looked into by one query. */
const TABLES = 20;

/**
 * The fields of a `delete` line a restore writes for what it takes away to put another day in its
 * place. Its member deleted none of that, and it can be put back from what was set aside.
 */
export const REPLACED = '{"replaced":true}';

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

/** Where the ids of what a restore brings back are kept, beside those of what is gone. */
const back = (restore: string) => `${restore}:back`;

/** Forgets the ids of a restore that is over. */
export async function forgetGone(keeper: D1Database, restore: string): Promise<void> {
  await keeper
    .prepare("DELETE FROM gone WHERE restore_id IN (?, ?)")
    .bind(restore, back(restore))
    .run();
}

/**
 * From the library itself: what its member deleted and is in none of its tables any more. Looks at
 * the things after the id `after`, and answers where the next look begins; null when all were seen.
 */
export async function goneFromLibrary(
  keeper: D1Database,
  db: D1Database,
  tables: Table[],
  restore: string,
  member: string,
  after: string,
  rows = ROWS,
): Promise<string | null> {
  // With MAX, SQLite takes the other columns from the row that has it: the last change.
  const { results } = await db
    .prepare(
      `SELECT entity_id AS id, op, fields, MAX(cursor) FROM changes WHERE user_id = ? AND entity_id > ?
       GROUP BY entity_id ORDER BY entity_id LIMIT ${rows}`,
    )
    .bind(member, after)
    .all<{ id: string; op: string; fields: string }>();
  const deleted = results
    .filter((r) => r.op === "delete" && r.fields !== REPLACED)
    .map((r) => r.id);
  const ids = await notThere(db, tables, deleted);
  if (ids.length) await add(keeper, restore, ids);
  return results.length < rows ? null : (results.at(-1)?.id ?? null);
}

/** Which of these ids no table has a row for. */
async function notThere(db: D1Database, tables: Table[], ids: string[]): Promise<string[]> {
  let left = ids;
  // Many tables in one query: a run may make a limited number of them.
  for (const some of inParts(tables.filter(hasId), TABLES)) {
    if (!left.length) break;
    const nowhere = some.map(
      (table) => `NOT EXISTS (SELECT 1 FROM ${quoted(table.name)} WHERE id = j.value)`,
    );
    const { results } = await db
      .prepare(`SELECT j.value AS id FROM json_each(?) j WHERE ${nowhere.join(" AND ")}`)
      .bind(JSON.stringify(left))
      .all<{ id: string }>();
    left = results.map((r) => r.id);
  }
  return left;
}

/**
 * Keeps which things of a backup's change log the library has no row for just before the restore:
 * those are the ones devices have to hear of again. A device that follows the log is past the
 * lines that once told it of them.
 */
export async function noteWhatComesBack(
  keeper: D1Database,
  db: D1Database,
  tables: Table[],
  restore: string,
  changes: Table,
  lines: string[],
): Promise<void> {
  const entity = at(changes, "entity_id");
  const ids = [...new Set(lines.map((line) => (JSON.parse(line) as string[])[entity] as string))];
  for (const part of inParts(ids, ROWS)) {
    const missing = await notThere(db, tables, part);
    if (missing.length) await add(keeper, back(restore), missing);
  }
}

/** The lines of a backup's change log about what came back. */
export async function aboutWhatCameBack(
  keeper: D1Database,
  restore: string,
  changes: Table,
  lines: string[],
): Promise<string[]> {
  const { results } = await keeper
    .prepare("SELECT id FROM gone WHERE restore_id = ?")
    .bind(back(restore))
    .all<{ id: string }>();
  const ids = new Set(results.map((r) => r.id));
  return lines.filter((line) =>
    ids.has((JSON.parse(line) as string[])[at(changes, "entity_id")] as string),
  );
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
    last.set(
      row[at(table, "entity_id")] as string,
      row[at(table, "op")] === "delete" && row[at(table, "fields")] !== REPLACED,
    );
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
