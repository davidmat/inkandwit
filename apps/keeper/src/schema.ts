/**
 * What is in the library's database, read from the database itself, so that a new table is in the
 * next backup without anybody thinking of it (docs/backups.md).
 */

/** Tables whose rows are not in a backup, and why. Their definitions are. */
export const LEFT_OUT: Record<string, string> = {
  sessions: "A sign-in that was ended must not come back; people sign in again",
  admin_sessions: "The same, in the portal",
  auth_challenges: "A sign-in under way, for minutes",
  sign_in_flows: "A round trip to Google under way, for minutes",
  assistant_connections:
    "An assistant that was disconnected must not come back; it is connected again",
  assistant_sign_ins: "Connecting an assistant, for minutes",
  extension_sign_ins: "Connecting the extension, for minutes",
  bench_sign_ins: "The admin's way into the test bench, for hours at most",
  admin_sign_ins: "The admin's way into the portal, for minutes",
  email_confirmations: "A link that confirms an address, for a day; asked for again",
  search_entries: "Where each entry of the search index is, which a restore numbers again",
  idempotency_keys: "Answers kept so that a repeated change is made once",
  dead_letters: "Work to be tried again, for days; what it is about is in the backup",
  x_capture_claims: "A read of X under way, for a minute",
  x_read_posts: "Which posts X returned today, for the day's count",
  // X's rules want a post gone everywhere soon after it was deleted there, and no copy in a backup
  // can follow that. An item keeps the text it was saved with, and the next check with X finds the
  // posts to ask about in the items themselves (`coverItems` in the API, decision 1909).
  x_captures: "Posts kept for every member, which X can give again",
  x_capture_posts: "Which posts those copies hold",
  x_edits: "Which of those copies X reported as edited",
  x_compliance_jobs: "Checks with X under way about those copies",
};

export interface Column {
  name: string;
  /**
   * Declared as bytes. JSON has none, so a backup says of each value what it was (`kinds`,
   * decision 1163); a backup from before holds every such value as hexadecimal.
   */
  blob: boolean;
  notNull: boolean;
  /**
   * Set for a bytes column whose values say in a backup what they were, `blob:` or `text:`
   * (decision 1163). A backup made before has none: its lines hold hexadecimal alone, and are
   * read and compared that way.
   */
  kinds?: true;
}

export interface Table {
  name: string;
  columns: Column[];
  /** Columns that point to a row of another table. */
  refs: { column: string; table: string }[];
}

export interface Schema {
  /** In the order they can be filled: a table after every table its rows point to. */
  tables: Table[];
  /**
   * Columns filled in after everything else, because two tables point to each other (`users` and
   * `invites`): the row is written without them first.
   */
  later: { table: string; column: string }[];
  /** The statements that make an empty database like this one. */
  sql: string[];
  /** Where each AUTOINCREMENT stands. A number that was used is never given out again. */
  sequences: Record<string, number>;
}

/** An identifier in a statement. */
export const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

export async function readSchema(db: D1Database): Promise<Schema> {
  const { results } = await db
    .prepare(
      `SELECT type, name, sql FROM sqlite_master
       WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'
       ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, rowid`,
    )
    .all<{ type: string; name: string; sql: string }>();
  // A full-text table keeps its index in tables of its own, which SQLite makes and fills itself.
  const virtual = results.filter((r) => /^\s*CREATE\s+VIRTUAL/i.test(r.sql)).map((r) => r.name);
  const own = results.filter((r) => !virtual.some((v) => r.name.startsWith(`${v}_`)));
  const names = own.filter((r) => r.type === "table").map((r) => r.name);

  const tables: Table[] = [];
  for (const name of names) {
    const [columns, refs] = (await db.batch([
      db.prepare(`PRAGMA table_info(${quoted(name)})`),
      db.prepare(`PRAGMA foreign_key_list(${quoted(name)})`),
    ])) as [
      D1Result<{ name: string; type: string; notnull: number }>,
      D1Result<{ from: string; table: string }>,
    ];
    tables.push({
      name,
      columns: columns.results.map((c) => {
        const blob = c.type.toUpperCase() === "BLOB";
        return { name: c.name, blob, notNull: c.notnull === 1, ...(blob ? { kinds: true } : {}) };
      }),
      refs: refs.results.map((r) => ({ column: r.from, table: r.table })),
    });
  }
  const hasSequences = await db
    .prepare("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'")
    .first();
  const sequences = hasSequences
    ? (
        await db
          .prepare("SELECT name, seq FROM sqlite_sequence")
          .all<{ name: string; seq: number }>()
      ).results
    : [];
  return {
    ...inOrder(tables),
    sql: own.map((r) => r.sql),
    sequences: Object.fromEntries(
      sequences.filter((s) => names.includes(s.name)).map((s) => [s.name, s.seq]),
    ),
  };
}

/** Puts tables after the ones they point to, leaving a column for later where they go in a circle. */
export function inOrder(tables: Table[]): Pick<Schema, "tables" | "later"> {
  const left = new Map(tables.map((table) => [table.name, table]));
  const placed: Table[] = [];
  const later: Schema["later"] = [];
  const waitsFor = (table: Table) =>
    table.refs.filter((ref) => left.has(ref.table) && !later.some((l) => same(l, table, ref)));
  const reaches = (from: string, to: string, seen = new Set<string>()): boolean => {
    if (seen.has(from)) return false;
    seen.add(from);
    const table = left.get(from);
    return Boolean(
      table && waitsFor(table).some((r) => r.table === to || reaches(r.table, to, seen)),
    );
  };
  while (left.size) {
    const free = [...left.values()].find((table) => waitsFor(table).length === 0);
    if (free) {
      left.delete(free.name);
      placed.push(free);
      continue;
    }
    const cut = [...left.values()]
      .flatMap((table) => waitsFor(table).map((ref) => ({ table, ref })))
      .find(
        ({ table, ref }) =>
          !table.columns.find((c) => c.name === ref.column)?.notNull &&
          (ref.table === table.name || reaches(ref.table, table.name)),
      );
    if (!cut) throw new Error(`tables that need each other: ${[...left.keys()].join(", ")}`);
    later.push({ table: cut.table.name, column: cut.ref.column });
  }
  return { tables: placed, later };
}

const same = (later: Schema["later"][number], table: Table, ref: { column: string }) =>
  later.table === table.name && later.column === ref.column;
