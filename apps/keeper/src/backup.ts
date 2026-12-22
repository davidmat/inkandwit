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
import { hashOf, nextRows, pack } from "./rows";
import { LEFT_OUT, readSchema, type Schema, type Table } from "./schema";
import type { Steps } from "./steps";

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
}

export const manifestKey = (id: string) => `db/${id}/manifest.json`;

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
    const { rows, bytes, tables } = written;
    const files = { copied: 0, bytes: 0, gone: 0 };
    for (const place of FILE_PLACES) {
      let after: string | null = "";
      for (let n = 1; after !== null; n++) {
        const from: string = after;
        const done = await steps.do(`files ${place} ${n}`, () => copyFiles(env, place, from));
        files.copied += done.copied;
        files.bytes += done.bytes;
        files.gone += done.gone;
        after = done.after;
      }
    }
    // Not before the files are there: a restore takes any day with a manifest for a whole one.
    await writeManifest(env, steps, written.manifest);
    await steps.do("end", async () => {
      await env.KEEPER.prepare(
        `UPDATE backups SET finished_at = ?, tables = ?, rows = ?, bytes = ?, files = ?,
           files_bytes = ?, files_gone = ? WHERE id = ?`,
      )
        .bind(Date.now(), tables, rows, bytes, files.copied, files.bytes, files.gone, begun.id)
        .run();
    });
    return { id: begun.id, rows, files: files.copied };
  } catch (error) {
    await steps.do("failed", async () => {
      await env.KEEPER.prepare("UPDATE backups SET finished_at = ?, error = ? WHERE id = ?")
        .bind(Date.now(), failure(error), begun.id)
        .run();
    });
    throw error;
  }
}

/** The rows of one member, or all of them, as a backup of rows alone. */
export async function backUpRows(
  env: Env,
  steps: Steps,
  begun: { id: string; at: number },
  member?: string,
): Promise<void> {
  const { manifest } = await writeAllRows(env, steps, begun, member);
  await writeManifest(env, steps, manifest);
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
      const from = after;
      const done = await steps.do(`${id} ${table.name} ${n}`, () =>
        writeChunk(env, id, table, from, member),
      );
      if (!done) break;
      const { bytes: packed, ...chunk } = done;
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
  env: Env,
  id: string,
  table: Table,
  after: number,
  member?: string,
): Promise<(Chunk & { bytes: number }) | null> {
  const rows = await nextRows(env.LIBRARY_DB, table, after, member);
  if (!rows) return null;
  const packed = await pack(rows.lines);
  // A name of its own for each try: the bucket refuses to overwrite. What a failed try left is
  // in no manifest and goes with the day.
  const key = `db/${id}/${table.name}/${crypto.randomUUID()}.jsonl.gz`;
  await env.BACKUPS.put(key, packed);
  return {
    key,
    after,
    last: rows.last,
    rows: rows.lines.length,
    hash: await hashOf(rows.lines),
    bytes: packed.byteLength,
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
  const done = { copied: 0, bytes: 0, gone: 0 };
  for (const key of keys) {
    const file = now.get(key);
    if (file && kept.get(key) !== file.etag) {
      const object = await env.FILES.get(key);
      // Deleted since it was listed: the next backup finds it gone.
      if (object) {
        await copy(object, env.BACKUPS, `files/${key}`, { [COPY_OF]: object.etag });
        done.copied++;
        done.bytes += object.size;
      }
    } else if (!file) {
      const object = await env.BACKUPS.get(`files/${key}`);
      if (object) await copy(object, env.BACKUPS, `gone/${key}`);
      await env.BACKUPS.delete(`files/${key}`);
      done.gone++;
    }
    if (done.copied + done.gone >= FILES_A_STEP || done.bytes >= BYTES_A_STEP)
      return { ...done, after: key };
  }
  return { ...done, after: end };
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
 * What went wrong, for the keeper's list. SQLite names tables and columns in its errors and never
 * a value, so no word of a library is in it; it is cut all the same.
 */
export const failure = (error: unknown) =>
  // The words of a JSON error quote the text it could not read.
  error instanceof SyntaxError
    ? "a part of the backup could not be read"
    : (error instanceof Error ? error.message : String(error)).slice(0, 300);
