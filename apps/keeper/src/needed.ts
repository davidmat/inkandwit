/**
 * Which files a library still needs: asked of its rows and not of where a copy is. A file that
 * is gone while a row names it was lost; one whose row went with it was deleted by its member.
 */
import { membersAmong, reachesStores, storeDatabase } from "./stores";

/** `<place>/<member>/<item>/...` */
const memberOf = (key: string) => key.split("/")[1] as string;

/** How far a long recording was heard: the API deletes it once the transcript is whole. */
const PASSES = /\.partial\.json$/;

/**
 * Those of `keys` that a row still needs: a saved copy by the row that names it, a capture by its
 * highlight, which takes its file along the moment it is deleted, and anything else by its item.
 * Asked of the database, and for a member whose library is in a store of its own, of that store.
 * An account whose day to be deleted has come needs none: its files go before its rows do.
 */
export async function neededFiles(env: Env, keys: string[]): Promise<Set<string>> {
  const needed = new Set<string>();
  const asked = keys.filter((key) => !PASSES.test(key));
  if (!asked.length) return needed;
  const members = await membersAmong(env.LIBRARY_DB, [...new Set(asked.map(memberOf))]);
  const shared = new Set<string>();
  const own: string[] = [];
  for (const { id, store } of members)
    if (store === "own" && reachesStores(env)) own.push(id);
    else shared.add(id);
  const ask = async (db: D1Database, some: string[]) => {
    const under = (place: string) => some.filter((key) => key.startsWith(`${place}/`));
    const snapshots = under("snapshots");
    const captures = under("captures");
    const others = some.filter((key) => !snapshots.includes(key) && !captures.includes(key));
    const parts = (list: string[]) =>
      JSON.stringify(
        list.map((key) => [key, memberOf(key), key.split("/")[2], key.split("/").at(-1)]),
      );
    const questions: [string[], string][] = [
      [
        snapshots,
        `JOIN snapshots s ON s.user_id = j.value ->> 1 AND s.item_id = j.value ->> 2
           AND s.r2_key = j.value ->> 0`,
      ],
      [
        captures,
        `JOIN highlights h ON h.id = j.value ->> 3 AND h.user_id = j.value ->> 1
           AND h.media_key = j.value ->> 0 AND h.deleted_at IS NULL`,
      ],
      [others, "JOIN items i ON i.id = j.value ->> 2 AND i.user_id = j.value ->> 1"],
    ];
    for (const [list, join] of questions) {
      if (!list.length) continue;
      const { results } = await db
        .prepare(`SELECT DISTINCT j.value ->> 0 AS key FROM json_each(?) j CROSS ${join}`)
        .bind(parts(list))
        .all<{ key: string }>();
      for (const { key } of results) needed.add(key);
    }
  };
  await ask(
    env.LIBRARY_DB,
    asked.filter((key) => shared.has(memberOf(key))),
  );
  for (const member of own)
    await ask(
      storeDatabase(env, member),
      asked.filter((key) => memberOf(key) === member),
    );
  return needed;
}
