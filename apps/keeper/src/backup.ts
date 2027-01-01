/**
 * One day's backup (docs/backups.md): every row of the library's database as packed text under
 * `db/<backup>/`, and a copy of every file its members keep under `files/`.
 *
 * Rows are read a few megabytes at a time while the library stays in use, so a backup is no single
 * moment: a table is read before the tables its rows point to, and so what a row needs is in the
 * backup unless it was deleted for good in those minutes.
 *
 * Files are copied once and again only when they change. One the library no longer has moves to
 * `gone/`. Nothing here deletes a backup: the bucket's own rules do, 28 days after a day's rows
 * were written and after a file moved (`scripts/provision.ts`), and until then they refuse to have
 * the rows overwritten or deleted, by this Worker too.
 */
import { neededFiles } from "./needed";
import { hashOf, nextRows, pack } from "./rows";
import { LEFT_OUT, quoted, readSchema, type Schema, type Table } from "./schema";
import type { Steps } from "./steps";
import { inStore, ownMembers, reachesStores, storeDatabase } from "./stores";

export interface Chunk {
  key: string;
  /** The rows in it: numbered above `after`, up to and with `last`. */
  after: number;
  last: number;
  rows: number;
  /** SHA-256 of its lines. */
  hash: string;
}

/** `db/<backup>/manifest.json`, written last: a backup without one is not finished. */
export interface Manifest {
  id: string;
  startedAt: number;
  finishedAt: number;
  schema: Schema;
  chunks: Record<string, Chunk[]>;
  /** Set when it holds one member's rows only: what a restore was about to replace. */
  member?: string;
  /** The libraries in stores of their own that night: how many were copied, and how many not. */
  stores?: { copied: number; failed: number };
}

export const manifestKey = (id: string) => `db/${id}/manifest.json`;

/**
 * `db/<backup>/stores/<member>/manifest.json`: the rows of one library that is in its member's
 * own store (decision 1156), beside the backup of the database it was made with. The tables are
 * the database's own, so it goes by that backup's `schema`. Written last, like the other.
 */
export interface StoreManifest {
  id: string;
  member: string;
  startedAt: number;
  finishedAt: number;
  chunks: Record<string, Chunk[]>;
}

export const storeManifestKey = (id: string, member: string) =>
  `db/${id}/stores/${member}/manifest.json`;

/** Where members' files are in the library's bucket (`FILE_PREFIXES` in the API). */
export const FILE_PLACES = ["captures", "media", "renditions", "snapshots"] as const;

/** Files, and bytes of them, copied by one step. */
const FILES_A_STEP = 200;
const BYTES_A_STEP = 1024 * 1024 * 1024;

/** To the millisecond: the newest backup is the last of the ids in order. */
const isoId = (at: number) => new Date(at).toISOString().slice(0, 23).replace(/[:.]/g, "-");

export interface BackedUp {
  id: string;
  rows: number;
  files: number;
}

export async function backUp(env: Env, steps: Steps, instance: string): Promise<BackedUp> {
  const begun = await steps.do("begin", async () => {
    const at = Date.now();
    // The day first, so that backups are listed in order; the instance, so that no two share one.
    const id = `${isoId(at)}-${instance.slice(-8)}`;
    await env.KEEPER.prepare("INSERT INTO backups (id, started_at) VALUES (?, ?)")
      .bind(id, at)
      .run();
    return { id, at };
  });
  try {
    const written = await writeAllRows(env, steps, begun);
    const { tables } = written;
    const stores = await copyStores(env, steps, begun.id, written.manifest.schema);
    const rows = written.rows + stores.rows;
    const bytes = written.bytes + stores.bytes;
    const files = { copied: 0, bytes: 0, gone: 0 };
    for (const place of FILE_PLACES) {
      let after: string | null = "";
      for (let n = 1; after !== null; n++) {
        const from: string = after;
        const done = await steps.do(`files ${place} ${n}`, () =>
          copyFiles(env, begun.id, place, from),
        );
        files.copied += done.copied;
        files.bytes += done.bytes;
        files.gone += done.gone;
        after = done.after;
      }
    }
    // Not before the files are there: a restore takes any day with a manifest for a whole one.
    await writeManifest(env, steps, {
      ...written.manifest,
      ...(stores.copied + stores.failed
        ? { stores: { copied: stores.copied, failed: stores.failed } }
        : {}),
    });
    await steps.do("end", async () => {
      // The database and every other store are in it, so it is finished and can be put back.
      // It is not a good backup while somebody's library is not in it: the list says so.
      await env.KEEPER.prepare(
        `UPDATE backups SET finished_at = ?, tables = ?, rows = ?, bytes = ?, files = ?,
           files_bytes = ?, files_gone = ?, error = ? WHERE id = ?`,
      )
        .bind(
          Date.now(),
          tables,
          rows,
          bytes,
          files.copied,
          files.bytes,
          files.gone,
          stores.failed
            ? `${stores.failed} of ${stores.copied + stores.failed} libraries in stores of their own could not be copied`
            : null,
          begun.id,
        )
        .run();
    });
    return { id: begun.id, rows, files: files.copied };
  } catch (error) {
    const reason = failure(error);
    await steps.do("failed", async () => {
      await env.KEEPER.prepare("UPDATE backups SET finished_at = ?, error = ? WHERE id = ?")
        .bind(Date.now(), reason, begun.id)
        .run();
    });
    // The run's own error is printed in a public log: it ends with the same words as the list.
    throw new Error(reason);
  }
}

/**
 * The rows of one member, or all of them, as a backup of rows alone. `from` says where a table's
 * rows are read: the library's database, unless the member's library is in a store of its own.
 */
export async function backUpRows(
  env: Env,
  steps: Steps,
  begun: { id: string; at: number },
  member?: string,
  from?: (table: string) => D1Database,
): Promise<void> {
  const { manifest } = await writeAllRows(env, steps, begun, member, from);
  await writeManifest(env, steps, manifest);
}

/** Text of rows one step copies from a store, about: a large library takes several. */
const STORE_BYTES_A_STEP = 64 * 1024 * 1024;

interface StoreCursor {
  /** The table it is at, in the order they are copied, and the last row copied of it. */
  table: number;
  after: number;
}

/**
 * Copies every library that is in its member's own store, each beside the backup of the
 * database: `db/<backup>/stores/<member>/`. Every store every night, also one that did not
 * change: the bucket deletes a day's rows after 28 days whatever became of the library since.
 *
 * A store that cannot be copied does not stop the others, nor the backup of the database: it is
 * counted, and the backup is listed with that as what went wrong.
 */
async function copyStores(
  env: Env,
  steps: Steps,
  id: string,
  schema: Schema,
): Promise<{ copied: number; failed: number; rows: number; bytes: number }> {
  const done = { copied: 0, failed: 0, rows: 0, bytes: 0 };
  if (!reachesStores(env)) {
    // A keeper that cannot reach the stores says so: a night that copied none is no good one.
    done.failed = await steps.do(`${id} stores out of reach`, async () => {
      const row = await env.LIBRARY_DB.prepare(
        "SELECT COUNT(*) AS n FROM users WHERE store = 'own'",
      ).first<{ n: number }>();
      return row?.n ?? 0;
    });
    return done;
  }
  // A table before the tables its rows point to, as for the database.
  const tables = schema.tables
    .filter((t) => inStore(t.name) && isMembers(t) && !(t.name in LEFT_OUT))
    .reverse();
  let after: string | null = "";
  for (let n = 1; after !== null; n++) {
    const from: string = after;
    const found = await steps.do(`${id} stores ${n}`, () => ownMembers(env.LIBRARY_DB, from));
    for (const member of found.ids) {
      try {
        const copied = await copyStore(env, steps, id, tables, member);
        done.copied++;
        done.rows += copied.rows;
        done.bytes += copied.bytes;
      } catch (error) {
        // Counted, and never with the error's words: a store's may quote a statement.
        console.error("a store could not be copied", failure(error));
        done.failed++;
      }
    }
    after = found.after;
  }
  return done;
}

async function copyStore(
  env: Env,
  steps: Steps,
  id: string,
  tables: Table[],
  member: string,
): Promise<{ rows: number; bytes: number }> {
  const startedAt = Date.now();
  const chunks: Record<string, Chunk[]> = {};
  const total = { rows: 0, bytes: 0 };
  let cursor: StoreCursor | null = { table: 0, after: -Number.MAX_SAFE_INTEGER };
  for (let n = 1; cursor !== null; n++) {
    const at: StoreCursor = cursor;
    const part = await steps.do(`${id} store ${member} ${n}`, () =>
      copySome(env, id, tables, member, at),
    );
    for (const { table, chunk, bytes } of part.written) {
      chunks[table] = [...(chunks[table] ?? []), chunk];
      total.rows += chunk.rows;
      total.bytes += bytes;
    }
    cursor = part.next;
  }
  const key = storeManifestKey(id, member);
  await steps.do(`${id} store ${member} manifest`, async () => {
    if (await env.BACKUPS.head(key)) return;
    const manifest: StoreManifest = { id, member, startedAt, finishedAt: Date.now(), chunks };
    await env.BACKUPS.put(key, JSON.stringify(manifest));
  });
  return total;
}

/** Copies a store's rows from where `cursor` says, until a step's worth is written. */
async function copySome(
  env: Env,
  id: string,
  tables: Table[],
  member: string,
  cursor: StoreCursor,
): Promise<{
  written: { table: string; chunk: Chunk; bytes: number }[];
  next: StoreCursor | null;
}> {
  const db = storeDatabase(env, member);
  // One question for every table: most of a library's tables are empty, and each is a call.
  const counted = (await db.batch(
    tables.map((t) =>
      db.prepare(`SELECT COUNT(*) AS n FROM ${quoted(t.name)} WHERE user_id = ?`).bind(member),
    ),
  )) as D1Result<{ n: number }>[];
  const written: { table: string; chunk: Chunk; bytes: number }[] = [];
  let text = 0;
  let { table: index, after } = cursor;
  for (; index < tables.length; index++, after = -Number.MAX_SAFE_INTEGER) {
    const table = tables[index] as Table;
    if (!counted[index]?.results[0]?.n) continue;
    for (;;) {
      if (text >= STORE_BYTES_A_STEP) return { written, next: { table: index, after } };
      const done = await writeChunk(
        db,
        env.BACKUPS,
        `db/${id}/stores/${member}/${table.name}`,
        table,
        after,
        member,
      );
      if (!done) break;
      const { bytes, text: read, ...chunk } = done;
      written.push({ table: table.name, chunk, bytes });
      text += read;
      after = chunk.last;
    }
  }
  return { written, next: null };
}

async function writeManifest(
  env: Env,
  steps: Steps,
  manifest: Omit<Manifest, "finishedAt">,
): Promise<void> {
  const key = manifestKey(manifest.id);
  await steps.do(`manifest of ${manifest.id}`, async () => {
    // A step that is tried again finds what its first try wrote, which nothing may overwrite.
    if (!(await env.BACKUPS.head(key)))
      await env.BACKUPS.put(key, JSON.stringify({ ...manifest, finishedAt: Date.now() }));
  });
}

/** Every row, or every row of one member, and what the manifest says of where they are. */
async function writeAllRows(
  env: Env,
  steps: Steps,
  { id, at }: { id: string; at: number },
  member?: string,
  from: (table: string) => D1Database = () => env.LIBRARY_DB,
): Promise<{
  tables: number;
  rows: number;
  bytes: number;
  manifest: Omit<Manifest, "finishedAt">;
}> {
  const schema = await steps.do(`tables of ${id}`, () => readSchema(env.LIBRARY_DB));
  const chunks: Record<string, Chunk[]> = {};
  let rows = 0;
  let bytes = 0;
  const wanted = schema.tables
    .filter((t) => !(t.name in LEFT_OUT) && (member === undefined || isMembers(t)))
    .reverse();
  for (const table of wanted) {
    const list: Chunk[] = [];
    let after = -Number.MAX_SAFE_INTEGER;
    for (let n = 1; ; n++) {
      const begin = after;
      const done = await steps.do(`${id} ${table.name} ${n}`, () =>
        writeChunk(from(table.name), env.BACKUPS, `db/${id}/${table.name}`, table, begin, member),
      );
      if (!done) break;
      const { bytes: packed, text: _, ...chunk } = done;
      list.push(chunk);
      rows += chunk.rows;
      bytes += packed;
      after = chunk.last;
    }
    chunks[table.name] = list;
  }
  const manifest = {
    id,
    startedAt: at,
    schema,
    chunks,
    ...(member === undefined ? {} : { member }),
  };
  return { tables: wanted.length, rows, bytes, manifest };
}

export const isMembers = (table: Table) => table.columns.some((c) => c.name === "user_id");

async function writeChunk(
  db: D1Database,
  bucket: R2Bucket,
  under: string,
  table: Table,
  after: number,
  member?: string,
): Promise<(Chunk & { bytes: number; text: number }) | null> {
  const rows = await nextRows(db, table, after, member);
  if (!rows) return null;
  const packed = await pack(rows.lines);
  // A name of its own for each try: the bucket refuses to overwrite. What a failed try left is
  // in no manifest and goes with the day.
  const key = `${under}/${crypto.randomUUID()}.jsonl.gz`;
  await bucket.put(key, packed);
  return {
    key,
    after,
    last: rows.last,
    rows: rows.lines.length,
    hash: await hashOf(rows.lines),
    bytes: packed.byteLength,
    text: rows.lines.reduce((sum, line) => sum + line.length, 0),
  };
}

/** The metadata that names the version of a file its copy was made from. */
const COPY_OF = "copyOf";

/**
 * Brings `files/<place>/` in step with the library, from the key after `after` on. Both lists are
 * in the order of their keys, so one walk along them tells what is new, changed and gone.
 */
async function copyFiles(
  env: Env,
  id: string,
  place: string,
  after: string,
): Promise<{ copied: number; bytes: number; gone: number; after: string | null }> {
  const listed = await env.FILES.list({
    prefix: `${place}/`,
    limit: 1000,
    ...(after ? { startAfter: after } : {}),
  });
  // What this step looks at ends where its list of the library's files does.
  const end = listed.truncated ? (listed.objects.at(-1)?.key ?? null) : null;
  const kept = await copiesBetween(env.BACKUPS, `files/${place}/`, after, end);
  const now = new Map(listed.objects.map((object) => [object.key, object]));
  const keys = [...new Set([...now.keys(), ...kept.keys()])].sort(byBytes);
  // What this step does, before it does any of it.
  const todo: { key: string; gone: boolean }[] = [];
  let bytes = 0;
  let until: string | null = end;
  for (const key of keys) {
    const file = now.get(key);
    if (file && kept.get(key) === file.etag) continue;
    todo.push({ key, gone: !file });
    bytes += file?.size ?? 0;
    if (todo.length >= FILES_A_STEP || bytes >= BYTES_A_STEP) {
      until = key;
      break;
    }
  }
  // Written down before their copies move: a step that is tried again finds them moved already.
  // One that stopped between the two counts some twice, which is no harm to an alert.
  const lost = await lostFiles(
    env,
    todo.filter((one) => one.gone).map((one) => one.key),
  );
  if (lost)
    await env.KEEPER.prepare("UPDATE backups SET files_lost = files_lost + ? WHERE id = ?")
      .bind(lost, id)
      .run();
  const done = { copied: 0, bytes: 0, gone: 0 };
  for (const { key, gone } of todo) {
    const object = await (gone ? env.BACKUPS.get(`files/${key}`) : env.FILES.get(key));
    if (gone) {
      if (object) await copy(object, env.BACKUPS, `gone/${key}`);
      await env.BACKUPS.delete(`files/${key}`);
      done.gone++;
    } else if (object) {
      // One deleted since it was listed is found gone by the next backup.
      await copy(object, env.BACKUPS, `files/${key}`, { [COPY_OF]: object.etag });
      done.copied++;
      done.bytes += object.size;
    }
  }
  return { ...done, after: until };
}

/** How many of the files that are gone a row still names (#839). Never a reason to stop the night. */
async function lostFiles(env: Env, keys: string[]): Promise<number> {
  try {
    return (await neededFiles(env, keys)).size;
  } catch (error) {
    console.error("could not ask whether files that are gone are still needed", failure(error));
    return 0;
  }
}

/** R2 lists keys by their bytes; JavaScript sorts by UTF-16 units. The same for the keys here. */
const byBytes = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The copies whose key is above `after`, up to and with `end`, with the version each was made from. */
async function copiesBetween(
  bucket: R2Bucket,
  prefix: string,
  after: string,
  end: string | null,
): Promise<Map<string, string | undefined>> {
  const found = new Map<string, string | undefined>();
  let startAfter = after ? `files/${after}` : undefined;
  for (;;) {
    const page = await bucket.list({
      prefix,
      include: ["customMetadata"],
      ...(startAfter ? { startAfter } : {}),
    });
    for (const object of page.objects) {
      const key = object.key.slice("files/".length);
      if (end !== null && key > end) return found;
      found.set(key, object.customMetadata?.[COPY_OF]);
    }
    if (!page.truncated) return found;
    startAfter = page.objects.at(-1)?.key;
  }
}

/** Copies a file with what is known of it. */
export async function copy(
  object: R2ObjectBody,
  to: R2Bucket,
  key: string,
  add: Record<string, string> = {},
): Promise<void> {
  const { [COPY_OF]: _, ...own } = object.customMetadata ?? {};
  await to.put(key, object.body, {
    ...(object.httpMetadata ? { httpMetadata: object.httpMetadata } : {}),
    customMetadata: { ...own, ...add },
  });
}

/**
 * What went wrong, for the keeper's list and for the run's own end, which the workflow prints in a
 * public log (#835). SQLite names tables and columns in its errors and never a value, so no word
 * of a library is in it. An id is taken out, since a step's name may hold an account's, and the
 * rest is cut.
 */
export const failure = (error: unknown) =>
  // The words of a JSON error quote the text it could not read. A step hands its error on as a
  // plain one, which keeps the name at most.
  error instanceof SyntaxError ||
  (error instanceof Error && (error.name === "SyntaxError" || /\bJSON\b/.test(error.message)))
    ? "a part of the backup could not be read"
    : (error instanceof Error ? error.message : String(error)).replace(ID, "(an id)").slice(0, 300);

const ID = /\b[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi;
