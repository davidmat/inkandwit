/**
 * Putting back what was lost, from one day's backup (docs/backups.md). Four kinds:
 *
 * - `test`: into the empty trial database, compared row for row with the backup and emptied again.
 *   Every Sunday, by itself.
 * - `member`: one member's rows and files. Everything it writes names that member; no other row is
 *   touched. The account is left paused, so nothing works on it until the admin has looked.
 * - `database`: everything, into a library's database that is empty.
 * - `files`: only the files that are missing.
 */
import {
  backUpRows,
  type Chunk,
  copy,
  FILE_PLACES,
  failure,
  isMembers,
  type Manifest,
  manifestKey,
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
import { hashOf, rowsBetween, unpack, type Write, writeRows } from "./rows";
import { LEFT_OUT, quoted, readSchema, type Schema, type Table } from "./schema";
import type { Steps } from "./steps";

export interface RestoreRequest {
  kind: "test" | "member" | "database" | "files";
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

/** Of a member and never replaced: what was spent, what was asked, and what devices follow. */
const NEVER_REPLACED = new Set(["changes", "usage", "run_scores", "data_requests"]);
/** Not put back for a member: links into an account, and what is measured or made again. */
const NOT_FOR_A_MEMBER = new Set(["invites", "member_storage", "reembeds"]);

/** Rows a restore may have to leave out: what was deleted for good while the backup ran. */
const mayBeSkipped = (rows: number) => Math.max(20, rows / 1000);

class Refused extends Error {}

export interface Outcome {
  rows: number;
  skipped: number;
  files: number;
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
    else done = { rows: 0, skipped: 0, files: await files(env, steps, request.member) };
    await steps.do("end", async () => {
      await env.KEEPER.prepare(
        "UPDATE restores SET finished_at = ?, rows = ?, skipped = ?, files = ? WHERE id = ?",
      )
        .bind(Date.now(), done.rows, done.skipped, done.files, instance)
        .run();
      await forgetGone(env.KEEPER, instance);
    });
    return done;
  } catch (error) {
    await steps.do("failed", async () => {
      await env.KEEPER.prepare("UPDATE restores SET finished_at = ?, error = ? WHERE id = ?")
        .bind(Date.now(), failure(error), instance)
        .run();
      await forgetGone(env.KEEPER, instance);
    });
    // A test that failed leaves no copy of anybody's library behind either.
    if (kind === "test") await steps.do("empty after a failure", () => empty(env.TRIAL));
    throw error;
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

async function chunkLines(env: Env, chunk: Chunk): Promise<string[]> {
  const object = await env.BACKUPS.get(chunk.key);
  if (!object) throw new Refused(`a part of the backup is missing: ${chunk.key}`);
  const lines = await unpack(object.body);
  if ((await hashOf(lines)) !== chunk.hash)
    throw new Refused(`a part of the backup was changed: ${chunk.key}`);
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
    const done = await steps.do(`fill ${table.name} ${n + 1}`, async () => {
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
  await steps.do("empty the trial database again", () => empty(db));

  if (wrong.length)
    throw new Refused(`not the same after a restore: ${[...new Set(wrong)].join(", ")}`);
  if (short > mayBeSkipped(backedUp))
    throw new Refused(`${short} of ${backedUp} rows could not be put back`);
  if (missing.gone)
    throw new Refused(`${missing.gone} of ${missing.looked} saved copies are not in the backup`);
  return { rows: backedUp - short, skipped: short, files: missing.looked };
}

/** Whether the saved copies some of the restored items point to are in the backup. */
async function missingFiles(env: Env, db: D1Database): Promise<{ looked: number; gone: number }> {
  const { results } = await db
    .prepare("SELECT r2_key FROM snapshots ORDER BY RANDOM() LIMIT 200")
    .all<{ r2_key: string }>();
  let gone = 0;
  for (const { r2_key: key } of results) {
    if ((await env.BACKUPS.head(`files/${key}`)) || (await env.BACKUPS.head(`gone/${key}`)))
      continue;
    // A row whose file the library does not have either is no fault of the backup.
    if (await env.FILES.head(key)) gone++;
  }
  return { looked: results.length, gone };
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
  const total = { rows: 0, skipped: 0, files: 0 };
  for (const table of target.tables) {
    // Which migrations ran is the new database's own to say.
    if (table.name in LEFT_OUT || table.name === "d1_migrations") continue;
    const done = await fill(
      env,
      steps,
      db,
      manifest,
      target,
      table,
      { existing: "replace", numbered: true },
      newer ? (lines, from) => withoutGone(env.KEEPER, instance, from, lines) : undefined,
    );
    total.rows += done.written;
    total.skipped += done.skipped;
  }
  await fillLater(env, steps, db, manifest, target);
  if (newer) await closeAccounts(env, steps, newer);
  await steps.do("set the counters", () => setSequences(db, manifest.schema));
  await steps.do("ask for the vectors", async () => {
    const { results } = await db.prepare("SELECT id FROM users").all<{ id: string }>();
    for (const { id } of results) await askForVectors(db, id);
  });
  return { ...total, files: await files(env, steps, undefined) };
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
    for (const chunk of manifest.chunks.users ?? [])
      for (const line of rowsOf("id", id)(await chunkLines(env, chunk), users))
        return { here, invite: (JSON.parse(line) as string[])[invite] as string };
    // What a restore was about to replace has no account in it: that row was never replaced.
    if (manifest.member === id) return { here, invite: null };
    throw new Refused("this member is not in that backup");
  });

  if (!request.deleted && !wasThere.here)
    throw new Refused("this account was deleted: it comes back only when its member asks");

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
    (t) => isMembers(t) && !(t.name in LEFT_OUT) && !NOT_FOR_A_MEMBER.has(t.name),
  );
  if (!request.deleted)
    for (let n = 1, after: string | null = ""; after !== null; n++) {
      const from: string = after;
      after = await steps.do(`what was deleted for good ${n}`, () =>
        goneFromLibrary(env.KEEPER, db, target.tables, instance, id, from),
      );
    }
  if (request.replace) {
    await backUpRows(env, steps, { id: `${instance}${BEFORE}`, at: Date.now() }, id);
    // Devices hear that everything they have is gone, and further on what there is instead.
    await steps.do("log what goes", async () => {
      await db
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
    for (const table of [...tables].reverse()) {
      if (NEVER_REPLACED.has(table.name)) continue;
      await steps.do(`clear ${table.name}`, async () => {
        const statement = db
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
  const devices = wasThere.here ? (manifest.chunks.changes ?? []) : [];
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
      await noteWhatComesBack(env.KEEPER, db, target.tables, instance, oldLog, others);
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
      await fill(env, steps, db, manifest, target, table, write, async (lines, from) => {
        const all = rowsOf("user_id", id)(lines, from);
        const own = request.deleted ? all : await withoutGone(env.KEEPER, instance, from, all);
        return table.name === "search_index" ? notIndexed(db, id, from, own) : own;
      }),
    );
  for (const [n, chunk] of devices.entries())
    await steps.do(`tell devices ${n + 1}`, async () => {
      const lines = await aboutWhatCameBack(env.KEEPER, instance, oldLog, await logOf(chunk));
      await writeRows(db, oldLog, log, lines, {
        existing: "keep",
        numbered: false,
        without: ["cursor"],
        set: { created_at: Date.now() },
      });
    });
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

/** `captures/<member>/<item>/<highlight>` */
const isCapture = (key: string) => key.startsWith("captures/");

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
  // `<place>/<member>/<item>/...`
  const items = [...new Set(keys.map((key) => key.split("/").slice(1, 3).join("/")))];
  const { results } = await env.LIBRARY_DB.prepare(
    `SELECT value AS item FROM json_each(?) JOIN items
       ON items.id = substr(value, instr(value, '/') + 1)
      AND items.user_id = substr(value, 1, instr(value, '/') - 1)`,
  )
    .bind(JSON.stringify(items))
    .all<{ item: string }>();
  const needed = new Set(results.map((r) => r.item));
  // A capture's file goes the moment its highlight is deleted, while the item stays.
  const { results: captures } = await env.LIBRARY_DB.prepare(
    `SELECT h.media_key AS key FROM json_each(?) j
       CROSS JOIN highlights h ON h.id = j.value AND h.deleted_at IS NULL
      WHERE h.media_key IS NOT NULL`,
  )
    .bind(JSON.stringify(keys.filter(isCapture).map((key) => key.split("/").at(-1))))
    .all<{ key: string }>();
  const captured = new Set(captures.map((r) => r.key));
  let copied = 0;
  for (const key of keys) {
    if (!needed.has(key.split("/").slice(1, 3).join("/"))) continue;
    if (isCapture(key) && !captured.has(key)) continue;
    if (await env.FILES.head(key)) continue;
    const object = await env.BACKUPS.get(`${from}/${key}`);
    if (!object) continue;
    await copy(object, env.FILES, key);
    copied++;
  }
  return { copied, after: page.truncated ? (page.objects.at(-1)?.key ?? null) : null };
}
