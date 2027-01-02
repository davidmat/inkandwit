/**
 * Files no item leads to any more (decision 1516): a stage that was at work while its item was
 * deleted for good can put a file there afterwards, and nothing else would ever find it. The
 * daily measurement lists every file of an account anyway, and hands them to this.
 *
 * It deletes what it cannot find an item for, so it takes care to have looked in the right place.
 */
import { storeFlag } from "./agent/runtime";
import { libraryOf } from "./store/remote";

/** A file younger than this may belong to an item that is still being saved. */
export const ORPHAN_AFTER_MS = 24 * 3600_000;
/** More lost items than this on one page, and more than are known, is no leftover. */
const MOST_LOST = 10;

/** The item a file belongs to: `<prefix>/<user>/<item>/…`, or `<prefix>/<user>/<item>.html`. */
const itemOf = (key: string) => key.split("/")[2]?.replace(/\.html$/, "") ?? "";

/** The keys among these files of one account whose item is no row of its library. */
export async function orphansAmong(
  env: Pick<Env, "DB" | "MEMBER_STORE" | "ENVIRONMENT">,
  userId: string,
  objects: { key: string; uploaded: Date }[],
  at: number,
): Promise<Set<string>> {
  const none = new Set<string>();
  const old = objects.filter(({ uploaded }) => uploaded.getTime() <= at - ORPHAN_AFTER_MS);
  const ids = [...new Set(old.map(({ key }) => itemOf(key)))].filter(Boolean);
  if (!ids.length) return none;
  // Where the library is, asked before and after: one that moved in between was looked for in a
  // place its rows had left, or had not reached.
  const flag = await storeFlag(env.DB, userId);
  if (flag === "moving") return none;
  const library = libraryOf(env, userId, flag);
  const { results } = await library
    .prepare(
      "SELECT i.id FROM json_each(?2) j CROSS JOIN items i ON i.id = j.value WHERE i.user_id = ?1",
    )
    .bind(userId, JSON.stringify(ids))
    .all<{ id: string }>();
  const known = new Set(results.map(({ id }) => id));
  const lost = new Set(ids.filter((id) => !known.has(id)));
  if (!lost.size) return none;
  // A library with no item at all, or with most of them missing, is one that was lost or put back
  // to an earlier day. Its files may be all that is left of it.
  const any = known.size
    ? true
    : (await library
        .prepare("SELECT 1 AS any FROM items WHERE user_id = ? LIMIT 1")
        .bind(userId)
        .first()) !== null;
  if (!any || (lost.size > MOST_LOST && lost.size > known.size)) {
    console.error("Files without an item were left: too many for leftovers", lost.size);
    return none;
  }
  if ((await storeFlag(env.DB, userId)) !== flag) return none;
  return new Set(old.filter(({ key }) => lost.has(itemOf(key))).map(({ key }) => key));
}
