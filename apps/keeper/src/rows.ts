/**
 * A table's rows as text and back. One row is one line, a JSON array that begins with the row's
 * own number (`rowid`); SQLite writes it, so a number comes back as the number it was. A chunk is
 * some megabytes of lines with the hash of them, by which a restore is compared with its backup.
 */
import { quoted, type Table } from "./schema";

/** Text of rows in one chunk, about; a single larger row is a chunk of its own. */
export const CHUNK_BYTES = 4 * 1024 * 1024;
/** Rows whose sizes are looked at to fill a chunk. */
const LOOK_AT = 5000;
/** A row larger than this goes to and from the database by itself: D1 takes 2 MB in one value. */
const LARGE_ROW = 700_000;
/** Text of rows written by one statement. */
const STATEMENT_BYTES = 800_000;
const STATEMENT_ROWS = 1000;

export interface Rows {
  /** One line for each row, in the order of their numbers. */
  lines: string[];
  /** The number of the last one. */
  last: number;
}

const size = (table: Table) =>
  table.columns.map((c) => `COALESCE(LENGTH(CAST(${quoted(c.name)} AS BLOB)), 4)`).join(" + ");

/**
 * A column declared as bytes holds whatever was put there: SQLite keeps a text as a text. So its
 * value goes into a backup with what it was in front, bytes as hexadecimal since JSON has none,
 * and comes back as that (decision 1163). Without it a passkey's public key, which the API keeps
 * as text in such a column, came back as bytes, and its passkey was refused.
 */
const value = (c: Table["columns"][number]) => {
  if (!c.blob) return quoted(c.name);
  const name = quoted(c.name);
  // A table as an older backup describes it: its lines are compared as that backup wrote them.
  if (!c.kinds) return `HEX(${name})`;
  return `CASE typeof(${name}) WHEN 'blob' THEN 'blob:' || HEX(${name}) WHEN 'text' THEN 'text:' || ${name} ELSE ${name} END`;
};

/**
 * Bytes columns whose values were text in the backups made before values said what they were:
 * those hold hexadecimal alone. A new bytes column never goes here.
 */
export const TEXT_BEFORE = new Set(["credentials.public_key"]);

/** The value a bytes column held, from what a backup's line has for it (`v`, an expression). */
const held = (table: string, c: Table["columns"][number], v: string) => {
  const before = TEXT_BEFORE.has(`${table}.${c.name}`)
    ? `CAST(UNHEX(${v}) AS TEXT)`
    : `UNHEX(${v})`;
  return `CASE WHEN typeof(${v}) <> 'text' THEN ${v} WHEN substr(${v}, 1, 5) = 'blob:' THEN UNHEX(substr(${v}, 6)) WHEN substr(${v}, 1, 5) = 'text:' THEN substr(${v}, 6) ELSE ${before} END`;
};

/** Arguments a function takes on D1 is 32 at most. */
const ARGUMENTS = 30;

/** A row's number and values as the text of one JSON array. */
function line(table: Table): string {
  const values = ["rowid", ...table.columns.map(value)];
  let text = "";
  for (let i = 0; i < values.length; i += ARGUMENTS) {
    const part = `json_array(${values.slice(i, i + ARGUMENTS).join(", ")})`;
    // `[a,b]` and `[c,d]` are joined into `[a,b,c,d]`.
    text = text ? `rtrim(${text}, ']') || ',' || substr(${part}, 2)` : part;
  }
  return text;
}

/** The next rows of a table after `after`, of one member when `member` is given; null at its end. */
export async function nextRows(
  db: D1Database,
  table: Table,
  after: number,
  member?: string,
): Promise<Rows | null> {
  const { results } = await db
    .prepare(
      `SELECT rowid AS r, ${size(table)} AS n FROM ${quoted(table.name)}
       WHERE rowid > ?1 ${member === undefined ? "" : "AND user_id = ?2"} ORDER BY rowid LIMIT ${LOOK_AT}`,
    )
    .bind(...(member === undefined ? [after] : [after, member]))
    .all<{ r: number; n: number }>();
  if (!results.length) return null;
  let bytes = 0;
  let count = 0;
  for (const row of results) {
    if (count && bytes + row.n > CHUNK_BYTES) break;
    bytes += row.n;
    count++;
  }
  const last = results[count - 1]?.r ?? after;
  return { lines: await rowsBetween(db, table, after, last, member), last };
}

/** The rows numbered above `after`, up to and with `last`. */
export async function rowsBetween(
  db: D1Database,
  table: Table,
  after: number,
  last: number,
  member?: string,
): Promise<string[]> {
  const where = `rowid > ?1 AND rowid <= ?2 ${member === undefined ? "" : "AND user_id = ?3"}`;
  const binds = member === undefined ? [after, last] : [after, last, member];
  const columns = table.columns.map(value).join(", ");
  const [small, large] = (await db.batch([
    db
      .prepare(
        `SELECT rowid AS r, ${line(table)} AS line FROM ${quoted(table.name)}
         WHERE ${where} AND ${size(table)} <= ${LARGE_ROW} ORDER BY rowid`,
      )
      .bind(...binds),
    db
      .prepare(
        `SELECT rowid AS r FROM ${quoted(table.name)} WHERE ${where} AND ${size(table)} > ${LARGE_ROW}`,
      )
      .bind(...binds),
  ])) as [D1Result<{ r: number; line: string }>, D1Result<{ r: number }>];
  const rows = small.results;
  for (const { r } of large.results) {
    const [row] = await db
      .prepare(`SELECT rowid, ${columns} FROM ${quoted(table.name)} WHERE rowid = ?`)
      .bind(r)
      .raw();
    if (row) rows.push({ r, line: JSON.stringify(row) });
  }
  if (large.results.length) rows.sort((a, b) => a.r - b.r);
  return rows.map((row) => row.line);
}

export interface Write {
  /** What a row that is already there means: it stays, or the backup's takes its place. */
  existing: "keep" | "replace";
  /** Gives each row the number it had, for a database that is filled from nothing. */
  numbered: boolean;
  /** Columns left empty for now. */
  without?: string[];
  /** Columns given another value. */
  set?: Record<string, string | number | null>;
}

/**
 * Writes lines a backup of `from` holds into the same table of `db`, which may have gained or
 * lost columns since: `to`. A row the database refuses, because the row it points to is not
 * there, is skipped and counted: it was deleted while the backup ran.
 */
export async function writeRows(
  db: D1Database,
  from: Table,
  to: Table,
  lines: string[],
  write: Write,
): Promise<{ written: number; skipped: number }> {
  const has = new Map(from.columns.map((c, index) => [c.name, index + 1]));
  const columns = to.columns.filter((c) => has.has(c.name) && !write.without?.includes(c.name));
  const names = [...(write.numbered ? ["rowid"] : []), ...columns.map((c) => quoted(c.name))].join(
    ", ",
  );
  const insert = `INSERT OR ${write.existing === "keep" ? "IGNORE" : "REPLACE"} INTO ${quoted(to.name)} (${names})`;
  const fixed = (name: string) =>
    write.set && Object.hasOwn(write.set, name) ? { value: write.set[name] ?? null } : null;

  const send = async (some: string[]): Promise<{ written: number; skipped: number }> => {
    const only = some.length === 1 ? some[0] : undefined;
    try {
      if (only !== undefined && only.length > STATEMENT_BYTES) {
        const row = JSON.parse(only) as (string | number | null)[];
        const binds = columns.map((c) => {
          const set = fixed(c.name);
          return set ? set.value : (row[has.get(c.name) as number] ?? null);
        });
        // One mark for each value: a bytes column's is named, to be looked at more than once.
        const marks = columns.map((c) =>
          c.blob ? `(SELECT ${held(from.name, c, "v")} FROM (SELECT ? AS v))` : "?",
        );
        const done = await db
          .prepare(`${insert} VALUES (${[...(write.numbered ? ["?"] : []), ...marks].join(", ")})`)
          .bind(...(write.numbered ? [row[0] ?? null] : []), ...binds)
          .run();
        return { written: Math.min(done.meta.changes, 1), skipped: 0 };
      }
      const sets: (string | number | null)[] = [];
      const picks = columns.map((c) => {
        const set = fixed(c.name);
        if (set) {
          sets.push(set.value);
          return `?${sets.length + 1}`;
        }
        const pick = `value ->> ${has.get(c.name)}`;
        return c.blob ? held(from.name, c, `(${pick})`) : pick;
      });
      const done = await db
        .prepare(
          `${insert} SELECT ${[...(write.numbered ? ["value ->> 0"] : []), ...picks].join(", ")} FROM json_each(?1)`,
        )
        .bind(`[${some.join(",")}]`, ...sets)
        .run();
      return { written: Math.min(done.meta.changes, some.length), skipped: 0 };
    } catch (error) {
      if (!/constraint/i.test(String(error))) throw error;
      if (some.length === 1) return { written: 0, skipped: 1 };
      // One of these is refused: halve until it is alone.
      const half = Math.ceil(some.length / 2);
      const first = await send(some.slice(0, half));
      const second = await send(some.slice(half));
      return {
        written: first.written + second.written,
        skipped: first.skipped + second.skipped,
      };
    }
  };

  const total = { written: 0, skipped: 0 };
  let batch: string[] = [];
  let bytes = 0;
  const flush = async () => {
    if (!batch.length) return;
    const { written, skipped } = await send(batch);
    total.written += written;
    total.skipped += skipped;
    batch = [];
    bytes = 0;
  };
  for (const line of lines) {
    if (batch.length >= STATEMENT_ROWS || bytes + line.length > STATEMENT_BYTES) await flush();
    batch.push(line);
    bytes += line.length;
  }
  await flush();
  return total;
}

export async function hashOf(lines: string[]): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(lines.join("\n")));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function pack(lines: string[]): Promise<ArrayBuffer> {
  const stream = new Response(lines.join("\n")).body as ReadableStream<Uint8Array>;
  return new Response(stream.pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
}

export async function unpack(body: ReadableStream): Promise<string[]> {
  const text = await new Response(body.pipeThrough(new DecompressionStream("gzip"))).text();
  // JSON escapes a line's own line breaks, so each of these ends a row.
  return text ? text.split("\n") : [];
}
