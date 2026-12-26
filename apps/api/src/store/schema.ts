import { STORE_MIGRATIONS } from "./schema.gen";

/**
 * A member's store brings its own tables up to date when it wakes (decision 1005, #555).
 *
 * The database of today is migrated once, by the deploy, before new code runs. A store is one of
 * many and wakes when its member comes, so it carries the list of what it has applied and applies
 * the rest itself, each migration whole or not at all. The migrations are the database's own
 * (`migrations/`, carried as text in `schema.gen.ts`), so a table is written once for both.
 *
 * For a while old code meets new stores and new code old ones: a deploy goes out over minutes,
 * and a rollback puts yesterday's code in front of stores today's code already brought forward.
 * So a store never fails on a migration it has that this code does not know, and decision 1088
 * (add first, take away in a later release) is what keeps the older code working on it.
 */
const APPLIED = "_store_schema";

export interface SchemaState {
  /** What this call applied, oldest first. */
  applied: string[];
  /** What the store has that this code does not know: a newer release was here. */
  ahead: string[];
}

export function upToDate(
  storage: DurableObjectStorage,
  migrations: readonly { name: string; sql: string }[] = STORE_MIGRATIONS,
): SchemaState {
  const sql = storage.sql;
  sql.exec(
    `CREATE TABLE IF NOT EXISTS ${APPLIED} (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)`,
  );
  const have = new Set(
    sql
      .exec(`SELECT name FROM ${APPLIED}`)
      .toArray()
      .map((row) => row.name as string),
  );
  const applied: string[] = [];
  for (const migration of migrations) {
    if (have.has(migration.name)) continue;
    storage.transactionSync(() => {
      // The file is applied as it is written, comments and all, so a store never runs other
      // words than the database did. A file that ends in a comment would end, for the store, in
      // a statement that is none: the last statement here is one that does nothing.
      sql.exec(`${migration.sql}\nSELECT 1;`);
      sql.exec(
        `INSERT INTO ${APPLIED} (name, applied_at) VALUES (?, ?)`,
        migration.name,
        Date.now(),
      );
    });
    applied.push(migration.name);
  }
  const known = new Set(migrations.map((migration) => migration.name));
  return { applied, ahead: [...have].filter((name) => !known.has(name)).sort() };
}

/** The migrations a store has applied, oldest first. */
export const schemaOf = (storage: DurableObjectStorage): string[] =>
  storage.sql
    .exec(`SELECT name FROM ${APPLIED} ORDER BY name`)
    .toArray()
    .map((row) => row.name as string);

/**
 * The one row of `users` a store keeps: its member's id and nothing else. The library's tables
 * point at `users(id)` and a store checks what a row points at, so the id has to be there; the
 * name, the address and everything else of an account stay in the register. No route reads this
 * row: `users` is the register's table, and a statement on it is refused in a store.
 */
export function standInFor(storage: DurableObjectStorage, member: string): void {
  storage.sql.exec(
    "INSERT OR IGNORE INTO invites (id, token_hash, created_at, expires_at) VALUES ('store', '', 0, 0)",
  );
  storage.sql.exec(
    "INSERT OR IGNORE INTO users (id, name, invite_id, created_at, updated_at) VALUES (?, '', 'store', 0, 0)",
    member,
  );
}
