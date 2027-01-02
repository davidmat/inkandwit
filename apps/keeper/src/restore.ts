/**
 * Putting back what was lost, from one day's backup (docs/backups.md). Five kinds:
 *
 * - `test`: into the empty trial database, compared row for row with the backup and emptied again.
 *   Every Sunday, by itself.
 * - `member`: one member's rows and files. Everything it writes names that member; no other row is
 *   touched. The account is left paused, so nothing works on it until the admin has looked.
 * - `database`: everything, into a library's database that is empty.
 * - `files`: only the files that are missing.
 * - `register`: nothing is put back. After the database went back to an earlier moment by
 *   Cloudflare's own means, it makes the register say again which libraries live in stores.
 */
import { LEAVING } from "@library/schema/table-places";
import {
  backUpRows,
  type Chunk,
  copy,
  FILE_PLACES,
  failure,
  isMembers,
  type Manifest,
  manifestKey,
  type StoreManifest,
  storeManifestKey,
} from "./backup";
import {
  aboutWhatCameBack,
  accountsGone,
  forgetGone,
  goneFromChanges,
  goneFromLibrary,
  noteWhatComesBack,
  REPLACED,
  stillThere,
  withoutGone,
} from "./gone";
import { neededFiles } from "./needed";
import { hashOf, rowsBetween, unpack, type Write, writeRows } from "./rows";
import { LEFT_OUT, quoted, readSchema, type Schema, type Table } from "./schema";
import type { Steps } from "./steps";
import { holdsLibrary, inStore, isOwn, reachesStores, storeDatabase } from "./stores";

export interface RestoreRequest {
  kind: "test" | "member" | "database" | "files" | "register";
  /** A backup's id, or the start of one such as its day; the newest finished one when left out. */
  backup?: string;
  /** The account's id, for `member`; for `files` optional. */
  member?: string;
  /**
   * For `member`: puts the library as it was that day in the place of the one there is, instead
   * of adding what is missing. What is there now is backed up first.
   */
  replace?: boolean;
  /**
   * For `member` and `database`: also what was deleted for good since that backup, an account
   * included. Only when the member it belonged to asks, or when the deletion was the damage.
   */
  deleted?: boolean;
}

/** Of a member and never replaced, and why. What is missing of them is still put back. */
const NEVER_REPLACED: Record<string, string> = {
  changes: "What devices follow: it only grows",
  usage: "What was spent stays spent",
  run_scores: "What a run was worth, beside what it cost",
  data_requests: "What a member asked of the owner, and the answer",
};

/**
 * Of an account that is there: neither put back nor cleared (#834). What a member took away here
 * leaves no line in the change log, so a restore cannot tell it from what was lost, and each of
 * these opens something again. An account that was gone gets them from the backup: it has no other.
 * A whole database gets them from the newest backup, whichever day the rest is from.
 */
const AS_THEY_ARE: Record<string, string> = {
  credentials: "A passkey that was removed, as of a lost phone, must not open the account again",
  identities: "The same for a Google account that was unlinked",
  push_devices: "A device that was taken off must not hear of the library again",
  push_sends: "When those devices were last told something",
};

/** Pages shared with the admin: a share that ended is never open again by a restore (#834). */
const SHARES: Record<string, string> = {
  reports: "A page is shared by its member alone, who can share it again",
  report_marks: "Where such a share is, for a library in a store",
};

/** Not put back for a member, and why. */
const NOT_FOR_A_MEMBER: Record<string, string> = {
  ...SHARES,
  invites: "Links into an account; the one it joined on comes back with an account that was gone",
  member_storage: "Measured again",
  reembeds: "Begun again by the restore itself",
  store_moves: "How the library moved into its store: the register's word on where it is now",
};

/** Rows a restore may have to leave out: what was deleted for good while the backup ran. */
const mayBeSkipped = (rows: number) => Math.max(20, rows / 1000);

class Refused extends Error {}

export interface Outcome {
  rows: number;
  skipped: number;
  files: number;
  /**
   * What a restore that ended must still say, in the keeper's own words. It is kept as the
   * restore's error, as a backup's is that copied all but some stores: everything is back, and
   * the portal shows the restore as one to look at.
   */
  said?: string;
  /** More of the same for the portal alone, such as an account's id. The run does not answer it. */
  aside?: string;
}

export async function restore(
  env: Env,
  steps: Steps,
  instance: string,
  request: RestoreRequest,
): Promise<Outcome> {
  const { kind } = request;
  await steps.do("begin", async () => {
    await env.KEEPER.prepare(
      `INSERT OR IGNORE INTO restores (id, kind, member, replaced, started_at) VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(instance, kind, request.member ?? null, request.replace ? 1 : 0, Date.now())
      .run();
  });
  try {
    const id = await steps.do("which backup", async () => {
      const found = await whichBackup(env, request.backup);
      await env.KEEPER.prepare("UPDATE restores SET backup_id = ? WHERE id = ?")
        .bind(found, instance)
        .run();
      return found;
    });
    const manifest = await readManifest(env, id);
    let done: Outcome;
    if (kind === "test") done = await test(env, steps, manifest);
    else if (kind === "database") done = await database(env, steps, manifest, instance, request);
    else if (kind === "member") done = await member(env, steps, manifest, instance, request);
    else if (kind === "register") done = await register(env, steps, manifest);
    else done = { rows: 0, skipped: 0, files: await files(env, steps, request.member) };
    await steps.do("end", async () => {
      await env.KEEPER.prepare(
        `UPDATE restores SET finished_at = ?, rows = ?, skipped = ?, files = ?, error = ?
         WHERE id = ?`,
      )
        .bind(
          Date.now(),
          done.rows,
          done.skipped,
          done.files,
          [done.said, done.aside].filter(Boolean).join(". ") || null,
          instance,
        )
        .run();
      await forgetGone(env.KEEPER, instance);
    });
    // What the run answers is printed where everybody can read it (docs/backups.md).
    const { aside: _, ...told } = done;
    return told;
  } catch (error) {
    const reason = failure(error);
    await steps.do("failed", async () => {
      await env.KEEPER.prepare("UPDATE restores SET finished_at = ?, error = ? WHERE id = ?")
        .bind(Date.now(), reason, instance)
        .run();
      await forgetGone(env.KEEPER, instance);
    });
    // A test that failed leaves no copy of anybody's library behind either.
    if (kind === "test") await steps.do("empty after a failure", () => empty(env.TRIAL));
    // The run's own error is printed in a public log: it ends with the same words as the list.
    throw new Error(reason);
  }
}

/** The newest finished backup of the whole library, or the newest whose id begins as asked. */
async function whichBackup(env: Env, asked = ""): Promise<string> {
  // From the bucket and not from the keeper's own list, which may be what was lost.
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.BACKUPS.list({
      prefix: `db/${asked}`,
      delimiter: "/",
      ...(cursor ? { cursor } : {}),
    });
    // With the whole id asked for, the first slash is the one behind it.
    ids.push(...page.delimitedPrefixes.map((p) => p.slice("db/".length, -1)));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  for (const id of ids.sort().reverse()) {
    if (id !== asked && id.endsWith(BEFORE)) continue;
    if (await env.BACKUPS.head(manifestKey(id))) return id;
  }
  throw new Refused(asked ? `there is no finished backup "${asked}"` : "there is no backup");
}

/** The end of the id of what a restore was about to replace: found by its whole id only. */
const BEFORE = "-before";

async function readManifest(env: Env, id: string): Promise<Manifest> {
  const object = await env.BACKUPS.get(manifestKey(id));
  if (!object) throw new Refused(`there is no backup "${id}"`);
  return object.json<Manifest>();
}

/** A part's name where everybody can read it: the key of a store's copy holds an account's id. */
const partOf = ({ key, last }: Chunk) =>
  `${key.split("/").at(-2)}${key.includes("/stores/") ? " of a store" : ""}, up to row ${last}`;

async function chunkLines(env: Env, chunk: Chunk): Promise<string[]> {
  const object = await env.BACKUPS.get(chunk.key);
  if (!object) throw new Refused(`a part of the backup is missing: ${partOf(chunk)}`);
  const lines = await unpack(object.body);
  if ((await hashOf(lines)) !== chunk.hash)
    throw new Refused(`a part of the backup was changed: ${partOf(chunk)}`);
  return lines;
}

/** Writes every chunk of a backup's table into `db`, a chunk a step. */
async function fill(
  env: Env,
  steps: Steps,
  db: D1Database,
  manifest: Manifest,
  target: Schema,
  table: Table,
  write: Write,
  pick: (lines: string[], from: Table) => Promise<string[]> | string[] = (lines) => lines,
  /** What its steps are called: a run names each step once. */
  as = "fill",
): Promise<{ written: number; skipped: number }> {
  const from = manifest.schema.tables.find((t) => t.name === table.name);
  const total = { written: 0, skipped: 0 };
  // A table made since the backup has nothing in it to put back.
  if (!from) return total;
  const without = [
    ...(write.without ?? []),
    ...target.later.filter((l) => l.table === table.name).map((l) => l.column),
  ];
  for (const [n, chunk] of (manifest.chunks[table.name] ?? []).entries()) {
    const done = await steps.do(`${as} ${table.name} ${n + 1}`, async () => {
      const lines = await pick(await chunkLines(env, chunk), from);
      return writeRows(db, from, table, lines, { ...write, without });
    });
    total.written += done.written;
    total.skipped += done.skipped;
  }
  return total;
}

/** One statement for many rows, each a JSON array of its values: a run may make so many queries. */
async function updateRows(db: D1Database, sql: string, rows: unknown[][]): Promise<void> {
  for (let i = 0; i < rows.length; i += 1000)
    await db
      .prepare(sql)
      .bind(JSON.stringify(rows.slice(i, i + 1000)))
      .run();
}

/** Fills the columns two tables that point to each other left empty. */
async function fillLater(
  env: Env,
  steps: Steps,
  db: D1Database,
  manifest: Manifest,
  target: Schema,
): Promise<void> {
  for (const { table, column } of target.later) {
    const from = manifest.schema.tables.find((t) => t.name === table);
    const index = from?.columns.findIndex((c) => c.name === column) ?? -1;
    if (!from || index < 0) continue;
    for (const [n, chunk] of (manifest.chunks[table] ?? []).entries())
      await steps.do(`fill ${table}.${column} ${n + 1}`, async () => {
        const values = (await chunkLines(env, chunk))
          .map((line) => JSON.parse(line) as (string | number | null)[])
          .map((row) => [row[0], row[index + 1] ?? null])
          .filter(([, value]) => value !== null);
        await updateRows(
          db,
          `UPDATE ${quoted(table)} SET ${quoted(column)} = j.value ->> 1
           FROM json_each(?) j WHERE ${quoted(table)}.rowid = j.value ->> 0`,
          values,
        );
      });
  }
}

/** A number AUTOINCREMENT gave out stays given out, also when its row is gone. */
async function setSequences(db: D1Database, schema: Schema): Promise<void> {
  for (const [name, seq] of Object.entries(schema.sequences)) {
    const set = await db
      .prepare("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = ?")
      .bind(seq, name)
      .run();
    if (!set.meta.changes)
      await db
        .prepare("INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)")
        .bind(name, seq)
        .run();
  }
}

// ---------------------------------------------------------------------------------------------
// The weekly test

async function test(env: Env, steps: Steps, manifest: Manifest): Promise<Outcome> {
  const db = env.TRIAL;
  const { schema } = manifest;
  // One step, so that one tried again begins with an empty database too.
  await steps.do("make the tables", async () => {
    await empty(db);
    await db.batch(schema.sql.map((sql) => db.prepare(sql)));
  });
  const skipped = new Set<string>();
  for (const table of schema.tables) {
    if (table.name in LEFT_OUT) continue;
    const done = await fill(env, steps, db, manifest, schema, table, {
      existing: "keep",
      numbered: true,
    });
    if (done.skipped) skipped.add(table.name);
  }
  await fillLater(env, steps, db, manifest, schema);
  await steps.do("set the counters", () => setSequences(db, schema));

  const wrong: string[] = [];
  for (const table of schema.tables)
    for (const [n, chunk] of (manifest.chunks[table.name] ?? []).entries()) {
      // Where a row had to be left out the text differs, and the count above says by how much.
      if (skipped.has(table.name)) continue;
      const same = await steps.do(
        `compare ${table.name} ${n + 1}`,
        async () =>
          (await hashOf(await rowsBetween(db, table, chunk.after, chunk.last))) === chunk.hash,
      );
      if (!same) wrong.push(table.name);
    }
  const { backedUp, short } = await steps.do("count the rows", async () => {
    let backedUp = 0;
    let short = 0;
    for (const [name, chunks] of Object.entries(manifest.chunks)) {
      const expected = chunks.reduce((sum, chunk) => sum + chunk.rows, 0);
      const row = await db
        .prepare(`SELECT COUNT(*) AS n FROM ${quoted(name)}`)
        .first<{ n: number }>();
      backedUp += expected;
      short += expected - (row?.n ?? 0);
    }
    return { backedUp, short };
  });
  const missing = await steps.do("look for the files", () => missingFiles(env, db));
  const stores = await testStores(env, steps, manifest);
  await steps.do("empty the trial database again", () => empty(db));

  if (wrong.length)
    throw new Refused(`not the same after a restore: ${[...new Set(wrong)].join(", ")}`);
  if (short > mayBeSkipped(backedUp))
    throw new Refused(`${short} of ${backedUp} rows could not be put back`);
  const gone = missing.gone + stores.files.gone;
  const lost = missing.lost + stores.files.lost;
  const looked = missing.looked + stores.files.looked;
  if (gone) throw new Refused(`${gone} of ${looked} saved copies are not in the backup`);
  if (stores.wrong)
    throw new Refused(
      `${stores.wrong} of ${stores.tried} copies of a store were not the same after a restore`,
    );
  if (stores.short > mayBeSkipped(stores.rows))
    throw new Refused(`${stores.short} of ${stores.rows} rows of stores could not be put back`);
  // Last, because the backup itself is good: it is what brings them back.
  if (lost > MAY_BE_LOST)
    throw new Refused(
      `${lost} of ${looked} files are missing from the library: put them back with the restore of files`,
    );
  return {
    rows: backedUp - short + stores.rows - stores.short,
    skipped: short + stores.short,
    files: looked,
  };
}

/** Copies of stores the weekly test puts back: others the week after, so each has its turn. */
export const STORES_TESTED = 5;
const WEEK_MS = 7 * 86_400_000;

/**
 * Puts some of the backup's copies of stores into the trial database, each by itself, and
 * compares them with what was backed up (decision 1156). A store's rows are numbered by that
 * store, so two cannot be in one database: the trial database is emptied for each, and holds the
 * accounts only, which a library's rows point to.
 */
async function testStores(
  env: Env,
  steps: Steps,
  manifest: Manifest,
): Promise<{ tried: number; wrong: number; rows: number; short: number; files: Looked }> {
  const db = env.TRIAL;
  const { schema } = manifest;
  const files: Looked = { looked: 0, gone: 0, lost: 0 };
  const done = { tried: 0, wrong: 0, rows: 0, short: 0, files };
  const members = await steps.do("which stores", async () => {
    const all: string[] = [];
    const prefix = `db/${manifest.id}/stores/`;
    let cursor: string | undefined;
    do {
      const page = await env.BACKUPS.list({
        prefix,
        delimiter: "/",
        ...(cursor ? { cursor } : {}),
      });
      all.push(...page.delimitedPrefixes.map((p) => p.slice(prefix.length, -1)));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    all.sort();
    const from = all.length
      ? (Math.floor(manifest.startedAt / WEEK_MS) * STORES_TESTED) % all.length
      : 0;
    return [...all.slice(from), ...all.slice(0, from)].slice(0, STORES_TESTED);
  });
  if (!members.length) return done;
  const accounts = ["invites", "users"]
    .map((name) => schema.tables.find((t) => t.name === name))
    .filter((t): t is Table => t !== undefined);
  const tables = schema.tables.filter((t) => inStore(t.name) && !(t.name in LEFT_OUT));
  await steps.do("empty for the stores", async () => {
    await empty(db);
    await db.batch(schema.sql.map((sql) => db.prepare(sql)));
  });
  const numbered: Write = { existing: "keep", numbered: true };
  for (const table of accounts)
    await fill(env, steps, db, manifest, schema, table, numbered, undefined, "accounts");
  for (const [index, member] of members.entries()) {
    const n = index + 1;
    const copy = await steps.do(`sample ${n}`, async () => {
      const object = await env.BACKUPS.get(storeManifestKey(manifest.id, member));
      // Without its manifest a copy was not finished, and the backup's list says a store failed.
      return object ? object.json<StoreManifest>() : null;
    });
    if (!copy) continue;
    done.tried++;
    await steps.do(`sample ${n} clear`, async () => {
      await db.batch([...tables].reverse().map((t) => db.prepare(`DELETE FROM ${quoted(t.name)}`)));
    });
    const whole: Manifest = { ...manifest, chunks: copy.chunks };
    let skipped = false;
    for (const table of tables) {
      const filled = await fill(
        env,
        steps,
        db,
        whole,
        schema,
        table,
        numbered,
        undefined,
        `sample ${n}`,
      );
      if (filled.skipped) skipped = true;
    }
    let same = true;
    for (const table of tables)
      for (const [part, chunk] of (copy.chunks[table.name] ?? []).entries()) {
        if (skipped) continue;
        const equal = await steps.do(
          `sample ${n} compare ${table.name} ${part + 1}`,
          async () =>
            (await hashOf(await rowsBetween(db, table, chunk.after, chunk.last))) === chunk.hash,
        );
        if (!equal) same = false;
      }
    if (!same) done.wrong++;
    const counted = await steps.do(`sample ${n} count`, async () => {
      let rows = 0;
      let short = 0;
      for (const [name, chunks] of Object.entries(copy.chunks)) {
        const expected = chunks.reduce((sum, chunk) => sum + chunk.rows, 0);
        const row = await db
          .prepare(`SELECT COUNT(*) AS n FROM ${quoted(name)}`)
          .first<{ n: number }>();
        rows += expected;
        short += expected - (row?.n ?? 0);
      }
      return { rows, short };
    });
    done.rows += counted.rows;
    done.short += counted.short;
    const found = await steps.do(`sample ${n} files`, () => missingFiles(env, db));
    files.looked += found.looked;
    files.gone += found.gone;
    files.lost += found.lost;
  }
  return done;
}

/** Files the weekly test looks for: saved pages, files that were uploaded, and captures. */
const FILES_LOOKED_FOR = { pages: 200, uploads: 100, captures: 100 };

/** Files the library may miss before the test fails: one can go in the moment it is looked for. */
export const MAY_BE_LOST = 3;

interface Looked {
  looked: number;
  /** In the library and not in the backup. */
  gone: number;
  /** Not in the library although it still has a row that needs it, whatever the backup holds. */
  lost: number;
}

/** Whether the files some of the restored rows name are in the backup, and in the library. */
async function missingFiles(env: Env, db: D1Database): Promise<Looked> {
  const some = (sql: string, most: number) =>
    `SELECT key FROM (${sql} ORDER BY RANDOM() LIMIT ${most})`;
  const { results } = await db
    .prepare(
      [
        some(
          "SELECT r2_key AS key FROM snapshots WHERE content_type LIKE 'text/html%'",
          FILES_LOOKED_FOR.pages,
        ),
        some(
          "SELECT r2_key AS key FROM snapshots WHERE content_type NOT LIKE 'text/html%'",
          FILES_LOOKED_FOR.uploads,
        ),
        some(
          "SELECT media_key AS key FROM highlights WHERE media_key IS NOT NULL AND deleted_at IS NULL",
          FILES_LOOKED_FOR.captures,
        ),
      ].join(" UNION ALL "),
    )
    .all<{ key: string }>();
  let gone = 0;
  const absent: string[] = [];
  for (const { key } of results) {
    if (!(await env.FILES.head(key))) absent.push(key);
    else if (!(await env.BACKUPS.head(`files/${key}`)) && !(await env.BACKUPS.head(`gone/${key}`)))
      gone++;
  }
  // What its member deleted since the backup has no row any more, and is not lost.
  return { looked: results.length, gone, lost: (await neededFiles(env, absent)).size };
}

/** Takes every table out of the trial database. */
export async function empty(db: D1Database): Promise<void> {
  const { tables, later } = await readSchema(db);
  // Nothing points at anything once the circle is cut and each table goes before those it needs.
  for (const { table, column } of later)
    await db.prepare(`UPDATE ${quoted(table)} SET ${quoted(column)} = NULL`).run();
  for (const table of [...tables].reverse())
    await db.prepare(`DROP TABLE IF EXISTS ${quoted(table.name)}`).run();
}

// ---------------------------------------------------------------------------------------------
// Everything

async function database(
  env: Env,
  steps: Steps,
  manifest: Manifest,
  instance: string,
  request: RestoreRequest,
): Promise<Outcome> {
  const db = env.LIBRARY_DB;
  if (manifest.member) throw new Refused("this backup holds one member only");
  const target = await steps.do("look at the database", async () => {
    const members = await db.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>();
    if (members?.n) throw new Refused("the library's database is not empty");
    return readSchema(db);
  });
  const newest = await steps.do("the newest backup", () => whichBackup(env));
  const newer =
    request.deleted || newest === manifest.id
      ? null
      : await deletedSince(env, steps, manifest, await readManifest(env, newest), instance);
  // A library that was moved into its member's store after this backup is still among the
  // backup's rows of the database. It is not put back here: the store has it, as it is now.
  const { moved, unasked } = await movedSince(env, steps, manifest, newest);
  const total = { rows: 0, skipped: 0, files: 0 };
  for (const table of target.tables) {
    // Which migrations ran is the new database's own to say.
    if (table.name in LEFT_OUT || table.name === "d1_migrations") continue;
    if (LEAVING.includes(table.name)) continue;
    const library = moved.size > 0 && inStore(table.name);
    // What a member closed since that day stays closed: the newest backup knows it, and the
    // change log does not.
    const latest = newer && (table.name in AS_THEY_ARE || table.name in SHARES) ? newer : null;
    const done = await fill(
      env,
      steps,
      db,
      latest ?? manifest,
      target,
      table,
      { existing: "replace", numbered: true },
      newer || library
        ? async (lines, from) => {
            const kept = library ? notOf(moved, lines, from) : lines;
            if (latest) return withTheirRows(db, from, kept);
            return newer ? withoutGone(env.KEEPER, instance, from, kept) : kept;
          }
        : undefined,
    );
    total.rows += done.written;
    total.skipped += done.skipped;
  }
  await fillLater(env, steps, db, manifest, target);
  if (moved.size > 0)
    await steps.do("libraries in their stores", () =>
      updateRows(
        db,
        "UPDATE users SET store = 'own' FROM json_each(?) j WHERE users.id = j.value ->> 0",
        [...moved].map((id) => [id]),
      ),
    );
  // A backup made while such a library was on its way holds its move as open. It ended since:
  // left open, the mover would go on copying from a database that has none of its rows.
  if (moved.size > 0 && target.tables.some((t) => t.name === "store_moves"))
    await steps.do("moves that ended since", () =>
      updateRows(
        db,
        `UPDATE store_moves SET state = 'done', ended_at = unixepoch() * 1000, lease_until = 0
         FROM json_each(?) j WHERE store_moves.user_id = j.value ->> 0 AND ended_at IS NULL`,
        [...moved].map((id) => [id]),
      ),
    );
  await numberEntries(steps, db);
  if (newer) await closeAccounts(env, steps, newer);
  await steps.do("set the counters", () => setSequences(db, manifest.schema));
  await steps.do("ask for the vectors", async () => {
    const { results } = await db.prepare("SELECT id FROM users").all<{ id: string }>();
    for (const { id } of results) await askForVectors(db, id);
  });
  return {
    ...total,
    files: await files(env, steps, undefined),
    // Everything is back, and this is said beside it: a library that moved today into one of
    // these stores would now be in the database too, as it was on the backup's day.
    ...(unasked > 0
      ? { said: `stores that could not be asked whether a library lives in them: ${unasked}` }
      : {}),
  };
}

/**
 * The newest backup's lines of a table whose account, and for a shared page whose item, the
 * database has: one made since the day that came back is not there.
 */
async function withTheirRows(db: D1Database, from: Table, lines: string[]): Promise<string[]> {
  let kept = lines;
  for (const { column, table } of from.refs) {
    const at = from.columns.findIndex((c) => c.name === column) + 1;
    const pointsTo = (line: string) => (JSON.parse(line) as (string | null)[])[at] ?? null;
    const { results } = await db
      .prepare(`SELECT j.value AS id FROM json_each(?) j JOIN ${quoted(table)} t ON t.id = j.value`)
      .bind(JSON.stringify([...new Set(kept.map(pointsTo))].filter((id) => id !== null)))
      .all<{ id: string }>();
    const there = new Set(results.map((row) => row.id));
    kept = kept.filter((line) => {
      const id = pointsTo(line);
      return id === null || there.has(id);
    });
  }
  return kept;
}

/** How often a store that does not answer is asked. */
const ASKED_TIMES = 3;

/** Stores asked in one step. */
const STORES_A_STEP = 200;

/** The members whose store a backup holds a copy of: their library was in it that night. */
async function storesIn(env: Env, backup: string): Promise<string[]> {
  const all: string[] = [];
  const prefix = `db/${backup}/stores/`;
  let cursor: string | undefined;
  do {
    const page = await env.BACKUPS.list({ prefix, delimiter: "/", ...(cursor ? { cursor } : {}) });
    all.push(...page.delimitedPrefixes.map((p) => p.slice(prefix.length, -1)));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return all;
}

/**
 * The members of a backup whose library the backup has in the database and their store now says
 * it holds (decision 1159): moved since. Each store is asked, since the register that knew is the
 * thing being put back, and a move made today is in no backup. Asking writes nothing, so the
 * store of a member who never moved stays as empty as it was. A store that cannot be asked does
 * not stop the restore, which is run when things are already wrong: it is asked three times, and
 * the newest backup then answers for it, which holds a copy of every store there was that night.
 * One that the newest backup does not know either is counted (`unasked`): its library is put
 * back, as for a member who never moved, and the restore says how many there were. A keeper
 * that reaches no store has none to ask, and no library has moved.
 */
async function movedSince(
  env: Env,
  steps: Steps,
  manifest: Manifest,
  newest: string,
): Promise<{ moved: Set<string>; unasked: number }> {
  const moved = new Set<string>();
  let unasked = 0;
  if (!reachesStores(env)) return { moved, unasked };
  const users = manifest.schema.tables.find((t) => t.name === "users");
  if (!users) return { moved, unasked };
  const inStores = new Set(
    await steps.do("stores of the newest backup", () => storesIn(env, newest)),
  );
  const id = users.columns.findIndex((c) => c.name === "id") + 1;
  const store = users.columns.findIndex((c) => c.name === "store") + 1;
  for (const [n, chunk] of (manifest.chunks.users ?? []).entries()) {
    const ids = await steps.do(`accounts of that day ${n + 1}`, async () =>
      (await chunkLines(env, chunk))
        .map((line) => JSON.parse(line) as string[])
        // One that was in its store that day has no library in this backup's database.
        .filter((row) => store === 0 || row[store] !== "own")
        .map((row) => row[id] as string),
    );
    for (let from = 0; from < ids.length; from += STORES_A_STEP) {
      const there = await steps.do(`moved since ${n + 1}.${from / STORES_A_STEP + 1}`, async () => {
        return holdingAmong(env, ids.slice(from, from + STORES_A_STEP), inStores);
      });
      for (const member of there.holding) moved.add(member);
      unasked += there.silent;
    }
  }
  return { moved, unasked };
}

/**
 * Which of these members' stores say that a library lives in them. A store that does not answer
 * is asked three times, and then the backup answers for it (`inStores`); one it does not know
 * either is counted as `silent`.
 */
async function holdingAmong(
  env: Env,
  members: string[],
  inStores: Set<string>,
): Promise<{ holding: string[]; silent: number }> {
  const holding: string[] = [];
  let silent = 0;
  for (const member of members) {
    let holds: boolean | undefined;
    for (let tries = 0; tries < ASKED_TIMES && holds === undefined; tries++)
      holds = await holdsLibrary(env, member).catch(() => undefined);
    if (holds === undefined) {
      holds = inStores.has(member);
      if (!holds) silent++;
    }
    if (holds) holding.push(member);
  }
  return { holding, silent };
}

// ---------------------------------------------------------------------------------------------
// The register after it went back to a moment

/** Accounts whose ids are written down for the portal; above that their number says enough. */
const ACCOUNTS_NAMED = 5;

/**
 * For a database that went back to an earlier moment (D1 Time Travel), while the stores stayed as
 * they are (decision 1501). The register may then say `shared` or `moving` of a library that has
 * long lived in its store: its member would be served the database's old rows, and the nightly
 * backup would copy the store no more. Each account that is not `own` is asked of its store; one
 * that holds its library is set to `own`, and its move is set to where the turn left it, so that
 * the mover takes the old rows out of the database as after any move. No store is written to, and
 * an account whose store holds nothing is left as it is.
 *
 * An account made after that moment is not in the register any more, while its store is there.
 * The backup knows it: how many there are is said, and their ids are kept for the portal alone.
 */
async function register(env: Env, steps: Steps, manifest: Manifest): Promise<Outcome> {
  const db = env.LIBRARY_DB;
  if (!reachesStores(env)) throw new Refused("this keeper cannot reach the stores");
  const inStores = new Set(
    await steps.do("stores of the backup", () => storesIn(env, manifest.id)),
  );
  let set = 0;
  let silent = 0;
  for (let n = 1, after: string | null = ""; after !== null; n++) {
    const from: string = after;
    const done = await steps.do(`accounts ${n}`, async () => {
      const { results } = await db
        .prepare(
          `SELECT id FROM users WHERE store <> 'own' AND id > ? ORDER BY id LIMIT ${STORES_A_STEP}`,
        )
        .bind(from)
        .all<{ id: string }>();
      const ids = results.map((row) => row.id);
      return {
        ...(await holdingAmong(env, ids, inStores)),
        after: ids.length < STORES_A_STEP ? null : (ids.at(-1) as string),
      };
    });
    if (done.holding.length)
      await steps.do(`in their stores ${n}`, async () => {
        const ids = JSON.stringify(done.holding);
        await db.batch([
          db
            .prepare(
              "UPDATE users SET store = 'own' FROM json_each(?) j WHERE users.id = j.value AND store <> 'own'",
            )
            .bind(ids),
          // `touched_at` of long ago: the schedule's next step sends the move's message.
          db
            .prepare(
              `INSERT INTO store_moves (user_id, state, asked_at, touched_at, turned_at)
               SELECT j.value, 'leaving', ?2, 0, ?2 FROM json_each(?1) j
                 JOIN users u ON u.id = j.value WHERE u.store = 'own'
               ON CONFLICT (user_id) DO UPDATE SET state = 'leaving', table_at = 0, row_at = 0,
                 sums = '', tries = 0, lease_until = 0, asked_at = ?2, touched_at = 0,
                 turned_at = ?2,
                 ended_at = NULL, reason = NULL`,
            )
            .bind(ids, Date.now()),
        ]);
      });
    set += done.holding.length;
    silent += done.silent;
    after = done.after;
  }
  const missing = await steps.do("accounts made since", async () => {
    const users = manifest.schema.tables.find((t) => t.name === "users");
    const id = (users?.columns.findIndex((c) => c.name === "id") ?? -1) + 1;
    const all: string[] = [];
    for (const chunk of id > 0 ? (manifest.chunks.users ?? []) : []) {
      const ids = (await chunkLines(env, chunk)).map((line) => (JSON.parse(line) as string[])[id]);
      const { results } = await db
        .prepare(
          `SELECT j.value AS id FROM json_each(?) j
           WHERE NOT EXISTS (SELECT 1 FROM users WHERE id = j.value)`,
        )
        .bind(JSON.stringify(ids))
        .all<{ id: string }>();
      all.push(...results.map((row) => row.id));
    }
    return { count: all.length, named: all.slice(0, ACCOUNTS_NAMED) };
  });
  const said = [
    silent ? `stores that could not be asked whether a library lives in them: ${silent}` : "",
    missing.count ? `accounts of the backup that the database does not have: ${missing.count}` : "",
  ].filter(Boolean);
  return {
    rows: set,
    skipped: 0,
    files: 0,
    ...(said.length ? { said: said.join(". ") } : {}),
    ...(missing.count ? { aside: `They are ${missing.named.join(", ")}` } : {}),
  };
}

/** The lines of a table that are not of these members. */
function notOf(members: Set<string>, lines: string[], from: Table): string[] {
  const user = from.columns.findIndex((c) => c.name === "user_id") + 1;
  if (user === 0) return lines;
  return lines.filter((line) => !members.has((JSON.parse(line) as string[])[user] as string));
}

/** Finds what was deleted for good between the backup and a newer one, and answers the newer. */
async function deletedSince(
  env: Env,
  steps: Steps,
  manifest: Manifest,
  newer: Manifest,
  instance: string,
): Promise<Manifest> {
  const tableOf = (of: Manifest, name: string) =>
    of.schema.tables.find((t) => t.name === name) as Table;
  for (const [n, chunk] of (newer.chunks.changes ?? []).entries())
    await steps.do(`deleted since ${n + 1}`, async () =>
      goneFromChanges(
        env.KEEPER,
        instance,
        tableOf(newer, "changes"),
        await chunkLines(env, chunk),
      ),
    );
  for (const [name, chunks] of Object.entries(newer.chunks))
    for (const [n, chunk] of chunks.entries())
      await steps.do(`still there ${name} ${n + 1}`, async () =>
        stillThere(env.KEEPER, instance, tableOf(newer, name), await chunkLines(env, chunk)),
      );
  await steps.do("accounts that went", async () => {
    const there = new Set<string>();
    const users = tableOf(newer, "users");
    const id = users.columns.findIndex((c) => c.name === "id") + 1;
    for (const chunk of newer.chunks.users ?? [])
      for (const line of await chunkLines(env, chunk))
        there.add((JSON.parse(line) as string[])[id] as string);
    for (const chunk of manifest.chunks.users ?? [])
      await accountsGone(
        env.KEEPER,
        instance,
        tableOf(manifest, "users"),
        await chunkLines(env, chunk),
        there,
      );
  });
  return newer;
}

/** An account that was paused, or was to be deleted, in the newer backup is so again. */
async function closeAccounts(env: Env, steps: Steps, newer: Manifest): Promise<void> {
  const users = newer.schema.tables.find((t) => t.name === "users") as Table;
  const at = (name: string) => users.columns.findIndex((c) => c.name === name) + 1;
  for (const [n, chunk] of (newer.chunks.users ?? []).entries())
    await steps.do(`accounts that are closed ${n + 1}`, async () => {
      const names = ["id", "paused_at", "paused_by", "removal_at"];
      const rows = (await chunkLines(env, chunk))
        .map((line) => JSON.parse(line) as (string | number | null)[])
        .map((row) => names.map((name) => row[at(name)] ?? null));
      await updateRows(
        env.LIBRARY_DB,
        `UPDATE users SET paused_at = j.value ->> 1, paused_by = j.value ->> 2,
           removal_at = j.value ->> 3 FROM json_each(?) j WHERE users.id = j.value ->> 0`,
        rows,
      );
    });
}

// ---------------------------------------------------------------------------------------------
// One member

async function member(
  env: Env,
  steps: Steps,
  manifest: Manifest,
  instance: string,
  request: RestoreRequest,
): Promise<Outcome> {
  const db = env.LIBRARY_DB;
  const id = request.member;
  if (!id) throw new Refused("which member is not said");
  const { schema } = manifest;
  const target = await steps.do("look at the database", () => readSchema(db));
  const tableOf = (name: string) => target.tables.find((t) => t.name === name) as Table;
  const rowsOf = (column: string, value: string) => (lines: string[], from: Table) =>
    lines.filter((line) => {
      const index = from.columns.findIndex((c) => c.name === column) + 1;
      return (JSON.parse(line) as unknown[])[index] === value;
    });

  const wasThere = await steps.do("look for the member", async () => {
    const here = Boolean(await db.prepare("SELECT 1 FROM users WHERE id = ?").bind(id).first());
    const users = schema.tables.find((t) => t.name === "users") as Table;
    const invite = users.columns.findIndex((c) => c.name === "invite_id") + 1;
    // Where the library was that day; a backup from before libraries could move says nothing.
    const store = users.columns.findIndex((c) => c.name === "store") + 1;
    for (const chunk of manifest.chunks.users ?? [])
      for (const line of rowsOf("id", id)(await chunkLines(env, chunk), users)) {
        const row = JSON.parse(line) as string[];
        return { here, invite: row[invite] as string, own: store > 0 && row[store] === "own" };
      }
    // What a restore was about to replace has no account in it: that row was never replaced.
    if (manifest.member === id) return { here, invite: null, own: false };
    throw new Refused("this member is not in that backup");
  });

  if (!request.deleted && !wasThere.here)
    throw new Refused("this account was deleted: it comes back only when its member asks");

  // A library in its member's own store is put back there (decision 1156): where it is now, or
  // for an account that is gone where it was that day, since its row comes back saying so. The
  // account's own rows are the register's either way.
  const own = await steps.do("where the library is", async () => {
    const there = wasThere.here ? await isOwn(db, id) : wasThere.own;
    if (there && !reachesStores(env))
      throw new Refused("this library is in a store of its own, which this keeper cannot reach");
    return there;
  });
  const library = own ? storeDatabase(env, id) : db;
  const dbOf = (table: string) => (own && inStore(table) ? library : db);
  // A store is asked about a library's tables only: the others are the register's.
  const held = (tables: Table[]) => (own ? tables.filter((t) => inStore(t.name)) : tables);
  // The rows of a library that was in its store that day are beside the backup, in a copy of
  // their own; one that was moved since is still among the database's rows of that day.
  const storeCopy = await steps.do("the store's copy", async () => {
    const object = await env.BACKUPS.get(storeManifestKey(manifest.id, id));
    return object ? object.json<StoreManifest>() : null;
  });
  // A library that was in its store that day is in no part of the database's backup. Without its
  // copy there is nothing to put back, and a `replace` would leave the store empty.
  if (wasThere.own && !storeCopy)
    throw new Refused("that day's copy of this member's store was not made");
  const backup: Manifest = storeCopy
    ? {
        ...manifest,
        chunks: {
          ...manifest.chunks,
          ...Object.fromEntries(
            schema.tables
              .filter((t) => inStore(t.name))
              .map((t) => [t.name, storeCopy.chunks[t.name] ?? []]),
          ),
        },
      }
    : manifest;

  // Closed first, so that nobody and nothing writes to the library meanwhile. It stays paused, and
  // a removal that was asked for is off: the admin resumes the account once they have looked.
  const paused = { paused_at: Date.now(), paused_by: "admin", removal_at: null };
  const pause = () =>
    db
      .prepare(
        "UPDATE users SET paused_at = COALESCE(paused_at, ?), paused_by = 'admin', removal_at = NULL WHERE id = ?",
      )
      .bind(paused.paused_at, id)
      .run();
  await steps.do("pause the account", async () => {
    await pause();
  });

  const tables = target.tables.filter(
    (t) =>
      isMembers(t) &&
      !(t.name in LEFT_OUT) &&
      !LEAVING.includes(t.name) &&
      !(t.name in NOT_FOR_A_MEMBER) &&
      !(wasThere.here && t.name in AS_THEY_ARE),
  );
  // A share goes with the library it was of, though none comes back: it points to an item.
  const cleared = target.tables.filter(
    (t) => t.name in SHARES || (tables.includes(t) && !(t.name in NEVER_REPLACED)),
  );
  if (!request.deleted)
    for (let n = 1, after: string | null = ""; after !== null; n++) {
      const from: string = after;
      after = await steps.do(`what was deleted for good ${n}`, () =>
        goneFromLibrary(env.KEEPER, library, held(target.tables), instance, id, from),
      );
    }
  if (request.replace) {
    await backUpRows(env, steps, { id: `${instance}${BEFORE}`, at: Date.now() }, id, dbOf);
    // Devices hear that everything they have is gone, and further on what there is instead.
    await steps.do("log what goes", async () => {
      await library
        .prepare(
          `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
             SELECT ?1, entity, entity_id, 'delete', '${REPLACED}', ?2 FROM
               (SELECT entity, entity_id, op, MAX(cursor) FROM changes WHERE user_id = ?1
                GROUP BY entity, entity_id)
             WHERE op = 'upsert'`,
        )
        .bind(id, Date.now())
        .run();
    });
    for (const table of [...cleared].reverse()) {
      await steps.do(`clear ${table.name}`, async () => {
        const statement = dbOf(table.name)
          .prepare(
            `DELETE FROM ${quoted(table.name)} WHERE rowid IN
               (SELECT rowid FROM ${quoted(table.name)} WHERE user_id = ? LIMIT 500)`,
          )
          .bind(id);
        while ((await statement.run()).meta.changes) {}
      });
    }
  }

  // A device that is past the backup's lines of the change log would never hear of what comes back,
  // so those lines are written once more at its end. An account that was gone has no such device.
  const log = tableOf("changes");
  const oldLog = schema.tables.find((t) => t.name === "changes") as Table;
  const devices = wasThere.here ? (backup.chunks.changes ?? []) : [];
  const logOf = async (chunk: Chunk) => {
    const own = rowsOf("user_id", id)(await chunkLines(env, chunk), oldLog);
    return request.deleted ? own : withoutGone(env.KEEPER, instance, oldLog, own);
  };
  for (const [n, chunk] of devices.entries())
    await steps.do(`what comes back ${n + 1}`, async () => {
      const lines = await logOf(chunk);
      // The account's settings go by its own id, which no table has as a row's: they are news to
      // a device only when they were replaced.
      const index = oldLog.columns.findIndex((c) => c.name === "entity_id") + 1;
      const others = request.replace
        ? lines
        : lines.filter((line) => (JSON.parse(line) as unknown[])[index] !== id);
      await noteWhatComesBack(env.KEEPER, library, held(target.tables), instance, oldLog, others);
    });

  const total = { rows: 0, skipped: 0, files: 0 };
  const add = (done: { written: number; skipped: number }) => {
    total.rows += done.written;
    total.skipped += done.skipped;
  };
  const write: Write = { existing: "keep", numbered: false };
  if (wasThere.invite) {
    // The account's row needs the invite it joined on, which went with it.
    add(
      await fill(
        env,
        steps,
        db,
        manifest,
        target,
        tableOf("invites"),
        write,
        rowsOf("id", wasThere.invite),
      ),
    );
    add(
      await fill(
        env,
        steps,
        db,
        manifest,
        target,
        tableOf("users"),
        { ...write, set: paused },
        rowsOf("id", id),
      ),
    );
  }
  await steps.do("check the account", async () => {
    if (!(await db.prepare("SELECT 1 FROM users WHERE id = ?").bind(id).first()))
      throw new Refused("the account could not be put back: another one has its e-mail address");
  });
  for (const table of tables)
    add(
      await fill(
        env,
        steps,
        dbOf(table.name),
        backup,
        target,
        table,
        write,
        async (lines, from) => {
          const all = rowsOf("user_id", id)(lines, from);
          const kept = request.deleted ? all : await withoutGone(env.KEEPER, instance, from, all);
          return table.name === "search_index" ? notIndexed(library, id, from, kept) : kept;
        },
      ),
    );
  for (const [n, chunk] of devices.entries())
    await steps.do(`tell devices ${n + 1}`, async () => {
      const lines = await aboutWhatCameBack(env.KEEPER, instance, oldLog, await logOf(chunk));
      await writeRows(library, oldLog, log, lines, {
        existing: "keep",
        numbered: false,
        without: ["cursor"],
        set: { created_at: Date.now() },
      });
    });
  await numberEntries(steps, library, id);
  await steps.do("ask for the vectors", () => askForVectors(db, id));
  return { ...total, files: await files(env, steps, id) };
}

/**
 * A full-text table has no key, so writing an entry twice would keep it twice: only entries for
 * what has none are put back.
 */
async function notIndexed(
  db: D1Database,
  member: string,
  from: Table,
  lines: string[],
): Promise<string[]> {
  if (!lines.length) return lines;
  const { results } = await db
    .prepare("SELECT kind || ':' || target_id AS key FROM search_index WHERE user_id = ?")
    .bind(member)
    .all<{ key: string }>();
  const there = new Set(results.map((r) => r.key));
  const at = (name: string) => from.columns.findIndex((c) => c.name === name) + 1;
  const [kind, target] = [at("kind"), at("target_id")];
  return lines.filter((line) => {
    const row = JSON.parse(line) as string[];
    return !there.has(`${row[kind]}:${row[target]}`);
  });
}

/** Entries of the search index that one step looks at. */
const ENTRIES_A_STEP = 5000;

/**
 * Each entry of the search index has a row in `search_entries` with its number (decision 1518),
 * by which the API finds it. A backup holds none, since an entry that is put back may get
 * another number: they are written again from the index, of everybody or of one member.
 */
async function numberEntries(steps: Steps, db: D1Database, member?: string): Promise<void> {
  const whose = member === undefined ? "" : "AND user_id = ?2";
  const binds = member === undefined ? [] : [member];
  if (member !== undefined)
    await steps.do("forget the old numbers", async () => {
      await db.prepare("DELETE FROM search_entries WHERE user_id = ?").bind(member).run();
    });
  let after: number | null = 0;
  for (let n = 1; after !== null; n++) {
    const from: number = after;
    after = await steps.do(`number the search entries ${n}`, async () => {
      const last = await db
        .prepare(
          `SELECT MAX(r) AS r, COUNT(*) AS n FROM (SELECT rowid AS r FROM search_index
           WHERE rowid > ?1 ${whose} ORDER BY rowid LIMIT ${ENTRIES_A_STEP})`,
        )
        .bind(from, ...binds)
        .first<{ r: number | null; n: number }>();
      if (!last?.r) return null;
      await db
        .prepare(
          `INSERT OR REPLACE INTO search_entries (entry, user_id, kind, target_id, item_id)
           SELECT rowid, user_id, kind, target_id, COALESCE(item_id, '') FROM search_index
           WHERE rowid > ?1 ${whose} AND rowid <= ${Number(last.r)} ORDER BY rowid`,
        )
        .bind(from, ...binds)
        .run();
      return last.n < ENTRIES_A_STEP ? null : last.r;
    });
  }
}

/**
 * Vectors are in no backup: they are made again from the text. A run without a model is one the
 * API's `stalled` step gives the model in use and starts (`recoverStalledReembeds`).
 */
async function askForVectors(db: D1Database, member: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO reembeds (user_id, model, kind, started_at, updated_at) VALUES (?, '', 'item', ?, 0)
       ON CONFLICT (user_id) DO UPDATE SET model = '', kind = 'item', cursor = '', done = 0,
         total = 0, started_at = excluded.started_at, updated_at = 0, finished_at = NULL`,
    )
    .bind(member, Date.now())
    .run();
}

// ---------------------------------------------------------------------------------------------
// Files

/** Files looked at by one step. */
const FILES_A_STEP = 500;

/**
 * Copies back the files the library does not have, of every member or of one. Only what an item
 * in the database still needs comes back, and a capture only with its highlight, so a file its
 * member deleted stays deleted. That is asked of the database and not of where the copy is: once
 * the library's bucket is lost, the next backup moves every copy to `gone/`.
 */
async function files(env: Env, steps: Steps, member: string | undefined): Promise<number> {
  let copied = 0;
  for (const from of ["files", "gone"])
    for (const place of FILE_PLACES) {
      const prefix = `${from}/${place}/${member === undefined ? "" : `${member}/`}`;
      let after: string | null = "";
      for (let n = 1; after !== null; n++) {
        const startAfter: string = after;
        const done = await steps.do(`${prefix} ${n}`, () =>
          copyBack(env, from, prefix, startAfter),
        );
        copied += done.copied;
        after = done.after;
      }
    }
  return copied;
}

async function copyBack(
  env: Env,
  from: string,
  prefix: string,
  startAfter: string,
): Promise<{ copied: number; after: string | null }> {
  const page = await env.BACKUPS.list({
    prefix,
    limit: FILES_A_STEP,
    ...(startAfter ? { startAfter } : {}),
  });
  const keys = page.objects.map((object) => object.key.slice(from.length + 1));
  const needed = await neededFiles(env, keys);
  let copied = 0;
  for (const key of keys) {
    if (!needed.has(key)) continue;
    if (await env.FILES.head(key)) continue;
    const object = await env.BACKUPS.get(`${from}/${key}`);
    if (!object) continue;
    await copy(object, env.FILES, key);
    copied++;
  }
  return { copied, after: page.truncated ? (page.objects.at(-1)?.key ?? null) : null };
}
