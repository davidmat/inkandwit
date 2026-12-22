/**
 * Moves a D1 database to another region (decision 410). D1 cannot change a database's location
 * once it exists, so a move is a new database, created with a location hint, and a copy of every
 * row. `provision.ts` calls it when the Wrangler config names a database from `MOVES` that does
 * not exist yet: the deploy that first names it creates it, copies the old one into it, and
 * deploys the Worker on it. The old database is left as it was, as a backup.
 *
 * The copy goes through D1's REST API, not `wrangler d1 export`, because export refuses databases
 * with virtual tables and the search index is an FTS5 table. Shadow tables of FTS5 are rebuilt by
 * inserting into the virtual table. Indexes and triggers are created after the rows, so triggers
 * do not fire twice for copied rows.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { type Api, cloudflareApi } from "./provision.ts";

export type Moves = Record<string, { from: string; location: string }>;

/**
 * Databases to create by copying another one, by new name. An entry goes again once its move is
 * done, as that of 09/12/2026 did (decision 1073): were the library's database ever lost, the next
 * deploy would otherwise fill the new one with the copy that was left behind that day, where a
 * restore needs an empty one.
 */
export const MOVES: Moves = {};

/** Where a database is made when it is not there: near its owner (decision 410). */
export const LOCATIONS: Record<string, string> = {
  "library-staging-weur": "weur",
  "library-production-weur": "weur",
};

export type SchemaRow = { type: string; name: string; tbl_name: string; sql: string };

/** Where a copy keeps the fingerprints of what it was given. */
const COPIED = "_move_copied";

const FTS_SHADOW = ["_data", "_idx", "_content", "_docsize", "_config"];

/** Tables, indexes and triggers to recreate, in the order to create them. */
export function plan(schema: SchemaRow[]) {
  const virtual = schema
    .filter((row) => row.type === "table" && /^CREATE VIRTUAL TABLE/i.test(row.sql))
    .map((row) => row.name);
  const internal = (name: string) =>
    name.startsWith("_cf_") ||
    name === COPIED ||
    name.startsWith("sqlite_") ||
    virtual.some((v) => FTS_SHADOW.some((suffix) => name === `${v}${suffix}`));
  const kept = schema.filter((row) => !internal(row.name) && !internal(row.tbl_name));
  return {
    tables: kept.filter((row) => row.type === "table"),
    virtual: new Set(virtual),
    after: [
      ...kept.filter((row) => row.type === "index"),
      ...kept.filter((row) => row.type === "view"),
      ...kept.filter((row) => row.type === "trigger"),
    ],
  };
}

/** Table names ordered so that a table comes after the tables its foreign keys point to. */
export function copyOrder(tables: string[], references: Record<string, string[]>): string[] {
  const order: string[] = [];
  const seen = new Set<string>();
  const visit = (name: string, path: Set<string>) => {
    if (seen.has(name) || path.has(name) || !tables.includes(name)) return;
    path.add(name);
    for (const parent of references[name] ?? []) if (parent !== name) visit(parent, path);
    path.delete(name);
    seen.add(name);
    order.push(name);
  };
  for (const name of tables) visit(name, new Set());
  return order;
}

/** One foreign key of a table: the table it points to, its column, and whether it may be null. */
export type ForeignKey = { parent: string; column: string; required: boolean };

/**
 * The order to copy tables in, and the nullable key columns to fill in after every table is
 * copied (#279). Required keys decide the order; a nullable key that points to a table copied
 * later (a cycle, such as invites.user_id and users.invite_id, or a table pointing to itself) is
 * left null at first. A cycle of required keys cannot be copied row by row, and stops the move.
 */
export function keyOrder(tables: string[], keys: Record<string, ForeignKey[]>) {
  const required: Record<string, string[]> = {};
  for (const table of tables)
    required[table] = (keys[table] ?? [])
      .filter((key) => key.required && key.parent !== table)
      .map((key) => key.parent);
  const order = copyOrder(tables, required);
  const at = new Map(order.map((name, i) => [name, i]));
  const deferred: Record<string, string[]> = {};
  for (const table of order)
    for (const key of keys[table] ?? []) {
      const parent = at.get(key.parent);
      if (parent === undefined || parent < (at.get(table) as number)) continue;
      if (key.required && key.parent !== table)
        throw new Error(`${table}.${key.column} and ${key.parent} form a cycle of required keys`);
      if (key.required) continue;
      deferred[table] = [...(deferred[table] ?? []), key.column];
    }
  return { order, deferred };
}

/** A value sent as its SQLite type and a JSON-safe form, back as that type. */
const decode = (type: string, value: string) =>
  `CASE ${type} WHEN 'blob' THEN unhex(${value}) WHEN 'integer' THEN CAST(${value} AS INTEGER) WHEN 'real' THEN CAST(${value} AS REAL) ELSE ${value} END`;

type Raw = { columns: string[]; rows: unknown[][] };
type Statement = { sql: string; params?: unknown[] };

function d1(api: Api, id: string) {
  return {
    async rows(sql: string, params: unknown[] = []): Promise<Raw> {
      const response = await api("POST", `/d1/database/${id}/raw`, { sql, params });
      const [first] = response.result as { results: Raw }[];
      if (!first) throw new Error(`D1 gave no result for: ${sql}`);
      return first.results;
    },
    async batch(statements: Statement[]) {
      if (statements.length > 0)
        await api("POST", `/d1/database/${id}/query`, { batch: statements });
    },
  };
}

const quoteName = (name: string) => `"${name.replaceAll('"', '""')}"`;
const PAGE = 200;
/** Keeps one REST call well under D1's limits on request size. */
const BATCH_BYTES = 900_000;

/** Copies every row of `fromId` into the empty database `toId`, then checks the row counts. */
export async function copyDatabase(
  api: Api,
  fromId: string,
  toId: string,
  log: (line: string) => void,
): Promise<Fingerprints> {
  const from = d1(api, fromId);
  const to = d1(api, toId);
  const schema = (
    await from.rows(
      "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid",
    )
  ).rows.map(([type, name, tbl_name, sql]) => ({ type, name, tbl_name, sql }) as SchemaRow);
  const { tables, virtual, after } = plan(schema);

  await to.batch(tables.map((row) => ({ sql: row.sql })));

  const keys: Record<string, ForeignKey[]> = {};
  for (const table of tables) {
    const found = await from.rows(
      `SELECT k."table", k."from", c."notnull" FROM pragma_foreign_key_list(?1) AS k
       JOIN pragma_table_info(?1) AS c ON c.name = k."from"`,
      [table.name],
    );
    keys[table.name] = found.rows.map(([parent, column, notnull]) => ({
      parent: String(parent),
      column: String(column),
      required: Number(notnull) === 1,
    }));
  }
  const names = tables.map((t) => t.name);
  const { order: copied, deferred } = keyOrder(
    names.filter((n) => !virtual.has(n)),
    keys,
  );
  const order = [...copied, ...names.filter((n) => virtual.has(n))];

  const columnsOf = async (table: string) =>
    (await from.rows("SELECT name FROM pragma_table_info(?)", [table])).rows.map(([name]) =>
      quoteName(String(name)),
    );

  for (const table of order) {
    // The rowid goes too, so the copy keeps it (the full-text index refers to rows by it).
    const columns = ["rowid", ...(await columnsOf(table))];
    // Each value travels as its SQLite type and a JSON-safe form: a blob as hex, an integer as
    // text (JSON numbers lose 64-bit integers), so text in a BLOB column stays text and a whole
    // REAL stays REAL.
    if (columns.length * 2 > 100) throw new Error(`${table} has more columns than D1 can bind`);
    const select = columns
      .map(
        (c) =>
          `typeof(${c}), CASE typeof(${c}) WHEN 'blob' THEN hex(${c}) WHEN 'integer' THEN CAST(${c} AS TEXT) ELSE ${c} END`,
      )
      .join(", ");
    const later = new Set((deferred[table] ?? []).map(quoteName));
    const values = columns
      .map((column, i) => {
        const [type, value] = [`?${2 * i + 1}`, `?${2 * i + 2}`];
        // A key into a table copied later is written once that table is there (#279). Both
        // parameters stay in the statement, so the row binds as every other row does.
        if (later.has(column)) return `CASE ${type} WHEN '' THEN ${value} END`;
        return decode(type, value);
      })
      .join(", ");
    const insert = `INSERT INTO ${quoteName(table)} (${columns.join(", ")}) VALUES (${values})`;
    let copied = 0;
    // Pages follow the rowid, so no row is skipped or read twice between pages.
    for (let after = "-9223372036854775808"; ; ) {
      const page = await from.rows(
        `SELECT ${select} FROM ${quoteName(table)} WHERE rowid > CAST(? AS INTEGER) ORDER BY rowid LIMIT ${PAGE}`,
        [after],
      );
      let batch: Statement[] = [];
      let bytes = 0;
      for (const row of page.rows) {
        const size = JSON.stringify(row).length;
        if (batch.length > 0 && bytes + size > BATCH_BYTES) {
          await to.batch(batch);
          batch = [];
          bytes = 0;
        }
        batch.push({ sql: insert, params: row });
        bytes += size;
      }
      await to.batch(batch);
      copied += page.rows.length;
      const last = page.rows.at(-1);
      if (!last || page.rows.length < PAGE) break;
      after = String(last[1]);
    }
    log(`  ${table}: ${copied} rows`);
  }

  // The keys left out above, now that the rows they point to are copied; before the triggers, so
  // none fires for a copied row.
  for (const [table, columns] of Object.entries(deferred)) {
    const quoted = columns.map(quoteName);
    const encoded = quoted
      .map(
        (c) =>
          `typeof(${c}), CASE typeof(${c}) WHEN 'blob' THEN hex(${c}) WHEN 'integer' THEN CAST(${c} AS TEXT) ELSE ${c} END`,
      )
      .join(", ");
    const set = quoted.map((c, i) => `${c} = ${decode(`?${2 * i + 2}`, `?${2 * i + 3}`)}`);
    const update = `UPDATE ${quoteName(table)} SET ${set.join(", ")} WHERE rowid = CAST(?1 AS INTEGER)`;
    const filled = quoted.map((c) => `${c} IS NOT NULL`).join(" OR ");
    let restored = 0;
    for (let after = "-9223372036854775808"; ; ) {
      const page = await from.rows(
        `SELECT CAST(rowid AS TEXT), ${encoded} FROM ${quoteName(table)} WHERE rowid > CAST(? AS INTEGER) AND (${filled}) ORDER BY rowid LIMIT ${PAGE}`,
        [after],
      );
      await to.batch(page.rows.map((row) => ({ sql: update, params: row })));
      restored += page.rows.length;
      const last = page.rows.at(-1);
      if (!last || page.rows.length < PAGE) break;
      after = String(last[0]);
    }
    log(`  ${table}: ${restored} rows given ${columns.join(", ")}`);
  }

  await to.batch(after.map((row) => ({ sql: row.sql })));

  // AUTOINCREMENT counters: copied rows only raise them to the highest row left, but the sync
  // cursor must never hand out a number a deleted row once had.
  const sequences = schema.some((row) => row.name === "sqlite_sequence")
    ? (await from.rows("SELECT name, CAST(seq AS TEXT) FROM sqlite_sequence")).rows
    : [];
  await to.batch(
    sequences.flatMap(([table, seq]) => [
      {
        sql: "UPDATE sqlite_sequence SET seq = CAST(?1 AS INTEGER) WHERE name = ?2",
        params: [seq, table],
      },
      {
        sql: "INSERT INTO sqlite_sequence (name, seq) SELECT ?2, CAST(?1 AS INTEGER) WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = ?2)",
        params: [seq, table],
      },
    ]),
  );

  // Every row compared on both sides, value and type: a row written to the old database while
  // the copy ran, or a value the copy changed, stops the deploy.
  const differing: string[] = [];
  const fingerprints: Fingerprints = {};
  for (const table of order) {
    const columns = await columnsOf(table);
    const [a, b] = [await readTable(from, table, columns), await readTable(to, table, columns)];
    if (a.length !== b.length) differing.push(`${table} (${a.length} rows, copied ${b.length})`);
    else if (a.some((row, i) => row !== b[i])) differing.push(`${table} (values differ)`);
    fingerprints[table] = { columns, hash: digest(a) };
  }
  const counters = async (db: D1) =>
    JSON.stringify(
      sequences.length > 0
        ? (await db.rows("SELECT name, CAST(seq AS TEXT) FROM sqlite_sequence ORDER BY name")).rows
        : [],
    );
  if ((await counters(from)) !== (await counters(to))) differing.push("sqlite_sequence");
  if (differing.length > 0) throw new Error(`Copy is incomplete: ${differing.join(", ")}`);
  const broken = await to.rows("SELECT count(*) FROM pragma_foreign_key_check");
  if (Number(broken.rows[0]?.[0]) > 0) throw new Error("Copy breaks foreign keys");
  // The copy remembers what it was given, so a later deploy can tell whether it took writes.
  await to.batch([
    {
      sql: `CREATE TABLE ${COPIED} (name TEXT PRIMARY KEY, columns TEXT NOT NULL, hash TEXT NOT NULL)`,
    },
    ...Object.entries(fingerprints).map(([table, { columns, hash }]) => ({
      sql: `INSERT INTO ${COPIED} (name, columns, hash) VALUES (?, ?, ?)`,
      params: [table, JSON.stringify(columns), hash],
    })),
  ]);
  log(`Copied ${order.length} tables`);
  return fingerprints;
}

/** Each copied table's columns and a hash of all its rows, as the old database had them. */
export type Fingerprints = Record<string, { columns: string[]; hash: string }>;
type D1 = ReturnType<typeof d1>;

const digest = (rows: string[]) => createHash("sha256").update(rows.join("\n")).digest("hex");

/** Every row of a table, quoted with its type, in rowid order. */
async function readTable(db: D1, table: string, columns: string[]): Promise<string[]> {
  const quoted = ["rowid", ...columns].map((c) => `quote(${c})`).join(" || ',' || ");
  const rows: string[] = [];
  for (let after = "-9223372036854775808"; ; ) {
    const page = await db.rows(
      `SELECT rowid, ${quoted} FROM ${quoteName(table)} WHERE rowid > CAST(? AS INTEGER) ORDER BY rowid LIMIT ${PAGE * 5}`,
      [after],
    );
    for (const row of page.rows) rows.push(String(row[1]));
    const last = page.rows.at(-1);
    if (!last || page.rows.length < PAGE * 5) return rows;
    after = String(last[0]);
  }
}

/**
 * The tables of the old database that changed after it was copied: writes the old API took
 * between the copy and the new API going live, which the move does not carry over.
 */
export async function changedSinceCopy(api: Api, fromId: string, copied: Fingerprints) {
  const from = d1(api, fromId);
  const changed: string[] = [];
  for (const [table, { columns, hash }] of Object.entries(copied))
    if (digest(await readTable(from, table, columns)) !== hash) changed.push(table);
  return changed;
}

/**
 * The tables of a copy that changed after it was made: writes it took as the live library.
 * Null when the copy does not say what it was given. Migrations run on the copy before the
 * deploy that puts it live, so its migration list and the tables and columns it gained do not
 * count: only the rows and columns it was copied with are compared.
 */
export async function writtenSinceCopy(api: Api, copyId: string): Promise<string[] | null> {
  const copy = d1(api, copyId);
  const kept = await copy.rows("SELECT count(*) FROM sqlite_master WHERE name = ?", [COPIED]);
  if (Number(kept.rows[0]?.[0]) === 0) return null;
  const copied = (await copy.rows(`SELECT name, columns, hash FROM ${COPIED} ORDER BY name`)).rows;
  const written: string[] = [];
  for (const [table, columns, hash] of copied) {
    if (table === "d1_migrations") continue;
    const rows = await readTable(copy, String(table), JSON.parse(String(columns)) as string[]);
    if (digest(rows) !== hash) written.push(String(table));
  }
  return written;
}

/** What the deploy that copied writes for the check after the new API is live. */
export const MOVE_CHECK = "move-check.json";
export type MoveCheck = { name: string; from: string; fromId: string; copied: Fingerprints };

/**
 * After the API deploy: warns (a GitHub annotation) when the old database took writes after the
 * copy, naming the tables, so they can be carried over by hand from the backup.
 */
async function check() {
  if (!existsSync(MOVE_CHECK)) return;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !accountId)
    throw new Error("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required");
  const move = JSON.parse(readFileSync(MOVE_CHECK, "utf8")) as MoveCheck;
  const changed = await changedSinceCopy(cloudflareApi(token, accountId), move.fromId, move.copied);
  if (changed.length === 0)
    console.log(`${move.from} took no writes after it was copied into ${move.name}`);
  else
    console.log(
      `::warning title=Writes after the database copy::${move.from} changed after it was copied into ${move.name}, in: ${changed.join(", ")}. Those changes are only in ${move.from}.`,
    );
}

if (import.meta.main && process.argv[2] === "check") {
  await check();
}
