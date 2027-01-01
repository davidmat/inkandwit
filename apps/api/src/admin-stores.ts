/**
 * The portal's Stores page (decision 1164): where the libraries live, and the asking for moves
 * into stores of their own. Counts and account ids only: nothing here reads a library.
 */
import {
  MOVE_FAILURES,
  MOVE_STUCK_MS,
  MOVES_ASKED,
  MOVES_AT_ONCE,
  type MoveFailure,
  type PortalStores,
} from "@library/schema";
import type { Actor } from "./admin-audit";
import { askMove } from "./store/moves";
import { now } from "./util";

type Place = keyof PortalStores["places"];

/**
 * Where an account's library is, as the page says it: on its way from the moment its move is
 * asked for, though the account says `moving` only once the queue has taken the move up. So a
 * press is seen at once, and the button it came from is not offered a second time.
 */
export const PLACE_SQL = `CASE WHEN u.store = 'shared' AND EXISTS
  (SELECT 1 FROM store_moves m WHERE m.user_id = u.id AND m.ended_at IS NULL)
  THEN 'moving' ELSE u.store END`;

export async function portalStores(
  db: D1Database,
  admin: string,
  at = now(),
): Promise<PortalStores> {
  const [places, open, failed, mine] = await db.batch<{
    store: Place;
    reason: MoveFailure;
    n: number;
    stuck: number;
  }>([
    db.prepare(
      `SELECT ${PLACE_SQL} AS store, COUNT(*) AS n FROM users u WHERE u.removal_at IS NULL
       GROUP BY 1`,
    ),
    db
      .prepare(
        `SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE asked_at < ?) AS stuck FROM store_moves
         WHERE ended_at IS NULL`,
      )
      .bind(at - MOVE_STUCK_MS),
    db.prepare(
      `SELECT m.reason, COUNT(*) AS n FROM store_moves m JOIN users u ON u.id = m.user_id
       WHERE m.state = 'failed' AND u.store <> 'own' AND u.removal_at IS NULL
       GROUP BY m.reason`,
    ),
    db.prepare(`SELECT ${PLACE_SQL} AS store FROM users u WHERE u.id = ?`).bind(admin),
  ]);
  const counted = { shared: 0, moving: 0, own: 0 };
  for (const row of places?.results ?? []) if (row.store in counted) counted[row.store] = row.n;
  return {
    places: counted,
    open: open?.results[0]?.n ?? 0,
    stuck: open?.results[0]?.stuck ?? 0,
    failed: MOVE_FAILURES.flatMap((reason) => {
      const libraries = failed?.results.find((row) => row.reason === reason)?.n ?? 0;
      return libraries ? [{ reason, libraries }] : [];
    }),
    mine: mine?.results[0]?.store ?? "shared",
  };
}

/**
 * Asks for moves. The admin's own library goes first: until it lives in its store nobody else's
 * is asked for, so that what a move does is seen on the admin's own library before a member's.
 * The others then go a group a press, the oldest accounts first, and one whose move failed after
 * those that were never asked.
 */
export async function askMoves(
  env: Env,
  actor: Actor,
  who: string,
  at = now(),
): Promise<{ asked: number } | { error: string; status: 400 | 409 }> {
  if (!(MOVES_ASKED as readonly string[]).includes(who))
    return { error: "no such group", status: 400 };
  if (who === "mine") return { asked: (await askMove(env, actor.id, at, actor)) ? 1 : 0 };
  const mine = await env.DB.prepare("SELECT store FROM users WHERE id = ?")
    .bind(actor.id)
    .first<{ store: Place }>();
  if (mine?.store !== "own")
    return { error: "Your own library moves first: the others wait for it.", status: 409 };
  const { results } = await env.DB.prepare(
    `SELECT u.id FROM users u LEFT JOIN store_moves m ON m.user_id = u.id
     WHERE u.store = 'shared' AND u.removal_at IS NULL
       AND (m.user_id IS NULL OR m.ended_at IS NOT NULL)
     ORDER BY m.user_id IS NOT NULL, u.created_at, u.id LIMIT ?`,
  )
    .bind(MOVES_AT_ONCE)
    .all<{ id: string }>();
  let asked = 0;
  for (const { id } of results) if (await askMove(env, id, at, actor)) asked++;
  return { asked };
}
