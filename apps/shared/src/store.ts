/**
 * What the shared work Worker keeps (decision 999): a row for each piece of work in its database,
 * and the work itself in its bucket under `<kind>/<key>`. Two clocks: a fetch is good for a day
 * from when it was made, and everything else goes thirty days after it was last asked for.
 */
import {
  FETCH_GOOD_MS,
  isSharedKey,
  SHARED_KINDS,
  SHARED_MAX_BYTES,
  SHARED_REMOVED_AT_ONCE,
  type SharedFigures,
  type SharedKind,
  WORK_KEPT_MS,
} from "@library/schema";

type Store = Pick<Env, "DB" | "WORK">;

/** An asking is noted this often at most: what matters is whether work is asked for at all. */
const NOTE_ASKED_MS = 24 * 3600_000;
/** Entries that go in one statement, and in one call to the bucket. */
const GO_AT_ONCE = 500;
/** Rounds of one run: what is left goes the next hour. */
const ROUNDS = 20;

const isKind = (kind: unknown): kind is SharedKind => SHARED_KINDS.includes(kind as SharedKind);
const place = (kind: SharedKind, key: string) => `${kind}/${key}`;
/** A fetch made at or before this moment is no longer given. */
const fetchedBefore = (at: number) => at - FETCH_GOOD_MS;

export async function find(
  { DB, WORK }: Store,
  kind: SharedKind,
  key: string,
  source: string,
  at: number,
): Promise<string | null> {
  if (!isKind(kind) || !isSharedKey(key) || !isSharedKey(source)) return null;
  const row = await DB.prepare(
    `SELECT made_at, asked_at FROM entries
     WHERE kind = ?1 AND key = ?2 AND NOT EXISTS (SELECT 1 FROM removed WHERE source = ?3)`,
  )
    .bind(kind, key, source)
    .first<{ made_at: number; asked_at: number }>();
  if (!row) return null;
  if (kind === "fetch" && row.made_at <= fetchedBefore(at)) return null;
  const object = await WORK.get(place(kind, key));
  if (!object) return null;
  const value = await object.text();
  // The link first: a removal that comes now must find this entry under this source too.
  await DB.batch([
    DB.prepare(
      `INSERT INTO sources (source, kind, key)
       SELECT ?1, kind, key FROM entries WHERE kind = ?2 AND key = ?3
       ON CONFLICT DO NOTHING`,
    ).bind(source, kind, key),
    DB.prepare(
      "UPDATE entries SET asked_at = ?1 WHERE kind = ?2 AND key = ?3 AND asked_at <= ?4",
    ).bind(at, kind, key, at - NOTE_ASKED_MS),
  ]);
  // Removed while it was read: not given.
  return (await isRemoved(DB, source)) ? null : value;
}

export async function keep(
  { DB, WORK }: Store,
  kind: SharedKind,
  key: string,
  source: string,
  value: string,
  at: number,
): Promise<boolean> {
  if (!isKind(kind) || !isSharedKey(key) || !isSharedKey(source)) return false;
  if (typeof value !== "string" || value.length > SHARED_MAX_BYTES) return false;
  const bytes = new TextEncoder().encode(value);
  if (bytes.byteLength > SHARED_MAX_BYTES) return false;
  if (await isRemoved(DB, source)) return false;
  const known = await DB.prepare("SELECT made_at FROM entries WHERE kind = ?1 AND key = ?2")
    .bind(kind, key)
    .first<{ made_at: number }>();
  // A fetch that is still good stays as it is: a day counts from when the page was first read,
  // or a page that is asked for every day would never be read again.
  if (known && kind === "fetch" && known.made_at > fetchedBefore(at)) return false;
  // The rows first, so that the work is never in the bucket with nothing that leads to it: a row
  // whose work is missing is found as nothing, and runs out like any other.
  await DB.batch([
    // Not for a source removed since the look above.
    DB.prepare(
      `INSERT INTO entries (kind, key, bytes, made_at, asked_at)
       SELECT ?1, ?2, ?3, ?4, ?4 WHERE NOT EXISTS (SELECT 1 FROM removed WHERE source = ?5)
       ON CONFLICT (kind, key) DO UPDATE SET
         bytes = CASE WHEN ?1 = 'fetch' THEN excluded.bytes ELSE bytes END,
         made_at = CASE WHEN ?1 = 'fetch' THEN excluded.made_at ELSE made_at END,
         asked_at = excluded.asked_at`,
    ).bind(kind, key, bytes.byteLength, at, source),
    DB.prepare(
      `INSERT INTO sources (source, kind, key)
       SELECT ?1, kind, key FROM entries
       WHERE kind = ?2 AND key = ?3 AND NOT EXISTS (SELECT 1 FROM removed WHERE source = ?1)
       ON CONFLICT DO NOTHING`,
    ).bind(source, kind, key),
  ]);
  // The same input gives the same work, so work that is kept is written once; a fetch is a new
  // read of its page, and work whose writing failed before is written now.
  if (!known || kind === "fetch" || !(await WORK.head(place(kind, key))))
    await WORK.put(place(kind, key), bytes);
  if (!(await isRemoved(DB, source))) return true;
  // Removed in between: what this call wrote goes with the rest. The removal may have passed
  // before the work was written, and then no row leads to it any more.
  await removeSource({ DB, WORK }, source, at);
  const left = await DB.prepare("SELECT 1 AS left FROM entries WHERE kind = ?1 AND key = ?2")
    .bind(kind, key)
    .first();
  if (!left) await WORK.delete(place(kind, key));
  return false;
}

export async function isRemoved(DB: D1Database, source: string): Promise<boolean> {
  return (
    (await DB.prepare("SELECT 1 AS removed FROM removed WHERE source = ?1")
      .bind(source)
      .first()) !== null
  );
}

/** Takes entries away: the work first, so a row is never left pointing at nothing for long. */
async function go(
  { DB, WORK }: Store,
  entries: { kind: SharedKind; key: string }[],
): Promise<void> {
  if (!entries.length) return;
  await WORK.delete(entries.map(({ kind, key }) => place(kind, key)));
  const list = JSON.stringify(entries.map(({ kind, key }) => [kind, key]));
  await DB.batch([
    DB.prepare(
      `DELETE FROM sources WHERE (kind, key) IN
       (SELECT value ->> 0, value ->> 1 FROM json_each(?1))`,
    ).bind(list),
    DB.prepare(
      `DELETE FROM entries WHERE (kind, key) IN
       (SELECT value ->> 0, value ->> 1 FROM json_each(?1))`,
    ).bind(list),
  ]);
}

/** Forgets one piece of work: the next to ask finds nothing and does it again. */
export async function drop(store: Store, kind: SharedKind, key: string): Promise<void> {
  if (isKind(kind) && isSharedKey(key)) await go(store, [{ kind, key }]);
}

/** Removes all that came from a source and keeps it out from then on. */
export function removeSource(store: Store, source: string, at: number): Promise<number> {
  return removeSources(store, [source], at);
}

/** The same for many sources, in as many statements as for one while little is kept for them. */
export async function removeSources(store: Store, sources: string[], at: number): Promise<number> {
  const list = sources.filter(isSharedKey);
  if (!list.length) return 0;
  if (list.length > SHARED_REMOVED_AT_ONCE) throw new Error("too many sources in one call");
  const given = JSON.stringify(list);
  // Marked first, so nothing of a source is kept or given while its entries go.
  await store.DB.prepare(
    `INSERT INTO removed (source, at) SELECT value, ?2 FROM json_each(?1) WHERE true
     ON CONFLICT DO NOTHING`,
  )
    .bind(given, at)
    .run();
  let gone = 0;
  for (;;) {
    const { results } = await store.DB.prepare(
      `SELECT DISTINCT s.kind, s.key FROM json_each(?1) j CROSS JOIN sources s ON s.source = j.value
       LIMIT ?2`,
    )
      .bind(given, GO_AT_ONCE)
      .all<{ kind: SharedKind; key: string }>();
    if (!results.length) return gone;
    await go(store, results);
    gone += results.length;
  }
}

export async function allowSource(DB: D1Database, source: string): Promise<void> {
  if (!isSharedKey(source)) return;
  await DB.prepare("DELETE FROM removed WHERE source = ?1").bind(source).run();
}

/** What ran out goes: a fetch a day after it was made, other work thirty days after it was last asked for. */
export async function runOut(store: Store, at: number): Promise<number> {
  let gone = 0;
  for (let round = 0; round < ROUNDS; round++) {
    const { results } = await store.DB.prepare(
      `SELECT kind, key FROM entries INDEXED BY entries_made
       WHERE kind = 'fetch' AND made_at <= ?1
       UNION ALL
       SELECT kind, key FROM entries INDEXED BY entries_asked
       WHERE asked_at <= ?2 AND kind <> 'fetch'
       LIMIT ?3`,
    )
      .bind(fetchedBefore(at), at - WORK_KEPT_MS, GO_AT_ONCE)
      .all<{ kind: SharedKind; key: string }>();
    if (!results.length) break;
    await go(store, results);
    gone += results.length;
  }
  return gone;
}

export async function figures(DB: D1Database): Promise<SharedFigures[]> {
  const { results } = await DB.prepare(
    "SELECT kind, COUNT(*) AS entries, SUM(bytes) AS bytes FROM entries GROUP BY kind",
  ).all<SharedFigures>();
  return SHARED_KINDS.map(
    (kind) => results.find((row) => row.kind === kind) ?? { kind, entries: 0, bytes: 0 },
  );
}
