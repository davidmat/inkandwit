/**
 * The assistants connected to an account (decision 1493, docs/accounts.md): what Membership lists
 * and ends. The grant itself is in the MCP Worker's own store, which the API cannot reach, so the
 * direction stays: the MCP Worker names the grant's connection before every call, and one that is
 * not here, or was ended, opens nothing and is revoked there.
 */
import type { AssistantConnection, AssistantConnections } from "@library/schema";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** A grant ends by itself after as many days without use (`refreshTokenIdleTTL` in apps/mcp). */
export const CONNECTION_IDLE_DAYS = 30;
/**
 * Days a row stays after its last use. Longer than a grant lives unused, so that a connection
 * that was ended is still known as ended for as long as one from before may be taken up.
 */
export const CONNECTION_KEPT_DAYS = 45;
/**
 * Until when a grant made before connections were recorded is taken up at its first call. By then
 * every one still in use has called, and any other has ended by itself.
 */
export const TAKEN_UP_UNTIL = Date.UTC(2027, 1, 10);

/** The longest name shown. An assistant names itself, so what it says is cut, never trusted. */
const NAME_LENGTH = 80;

export function shownName(name: string): string {
  const plain = name
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return [...plain].slice(0, NAME_LENGTH).join("") || "An assistant";
}

/** The row that says an account ended everything from before, whether it had called yet or not. */
const beforeId = (userId: string) => `before:${userId}`;

/** What `userActive` is told of a grant: open, and its last use noted at most once an hour. */
export async function connectionOpen(
  db: D1Database,
  userId: string,
  connection: AssistantConnection,
  at: number,
): Promise<boolean> {
  const found = await db
    .prepare(
      "SELECT last_used_at, ended_at FROM assistant_connections WHERE id = ? AND user_id = ?",
    )
    .bind(connection.id, userId)
    .first<{ last_used_at: number; ended_at: number | null }>();
  if (found) {
    if (found.ended_at !== null) return false;
    if (at - found.last_used_at >= HOUR_MS)
      await db
        .prepare(
          "UPDATE assistant_connections SET last_used_at = ? WHERE id = ? AND user_id = ? AND ended_at IS NULL",
        )
        .bind(at, connection.id, userId)
        .run();
    return true;
  }
  if (!connection.before || at >= TAKEN_UP_UNTIL) return false;
  // Two first calls at once make one row; neither may bring back what was ended meanwhile.
  await db
    .prepare(
      `INSERT OR IGNORE INTO assistant_connections (id, user_id, client_name, connected_at, last_used_at)
       SELECT ?1, ?2, ?3, ?4, ?5
       WHERE NOT EXISTS (SELECT 1 FROM assistant_connections WHERE id = ?6 AND user_id = ?2)`,
    )
    .bind(
      connection.id,
      userId,
      shownName(connection.clientName),
      // The day it was taken up: when its grant was made is the other Worker's to know.
      at,
      at,
      beforeId(userId),
    )
    .run();
  return !(await connectionEnded(db, userId, connection.id));
}

/** Whether a connection opens nothing any more: ended, or not known. */
export async function connectionEnded(
  db: D1Database,
  userId: string,
  id: string,
): Promise<boolean> {
  const open = await db
    .prepare(
      "SELECT 1 AS open FROM assistant_connections WHERE id = ? AND user_id = ? AND ended_at IS NULL",
    )
    .bind(id, userId)
    .first();
  return open === null;
}

/** The account's connected assistants, newest first. One whose grant ran out unused is not shown. */
export async function assistantConnections(
  db: D1Database,
  userId: string,
  at: number,
): Promise<AssistantConnections> {
  const { results } = await db
    .prepare(
      `SELECT id, client_name, connected_at, last_used_at FROM assistant_connections
       WHERE user_id = ? AND ended_at IS NULL AND last_used_at > ?
       ORDER BY connected_at DESC, id`,
    )
    .bind(userId, at - CONNECTION_IDLE_DAYS * DAY_MS)
    .all<{ id: string; client_name: string; connected_at: number; last_used_at: number }>();
  return {
    connections: results.map((row) => ({
      id: row.id,
      name: row.client_name,
      connectedAt: row.connected_at,
      lastUsedAt: row.last_used_at > row.connected_at ? row.last_used_at : null,
    })),
  };
}

/** Ends one of the account's assistants. False when the account has no such connection. */
export async function disconnectAssistant(
  db: D1Database,
  userId: string,
  id: string,
  at: number,
): Promise<boolean> {
  const ended = await db
    .prepare(
      `UPDATE assistant_connections SET ended_at = ?1, last_used_at = ?1
       WHERE id = ?2 AND user_id = ?3 AND ended_at IS NULL`,
    )
    .bind(at, id, userId)
    .run();
  return ended.meta.changes === 1;
}

/**
 * What a session of the account opened elsewhere, ended in the batch that ends its sessions
 * (decisions 1493 and 1494): its assistants, the admin's portal and bench, and every hand-off
 * under way, whose ticket outlives the session it was given to. `when` is SQL over the account as
 * `?1` and its own values from `?2`: nothing ends unless it holds, as for the sessions.
 */
export function endWhatWasOpened(
  db: D1Database,
  userId: string,
  at: number,
  when: { sql: string; binds: string[] },
): D1PreparedStatement[] {
  const all = (sql: string, ...more: (string | number)[]) =>
    db.prepare(`${sql} AND ${when.sql}`).bind(userId, ...when.binds, ...more);
  const next = when.binds.length + 2;
  return [
    all(
      `UPDATE assistant_connections SET ended_at = ?${next}, last_used_at = ?${next}
       WHERE user_id = ?1 AND ended_at IS NULL`,
      at,
    ),
    // One from before that has not called yet has no row to end: this says that it may not start.
    db
      .prepare(
        `INSERT OR REPLACE INTO assistant_connections (id, user_id, client_name, connected_at, last_used_at, ended_at)
         SELECT ?${next}, u.id, '', ?${next + 1}, ?${next + 1}, ?${next + 1} FROM users u WHERE u.id = ?1 AND ${when.sql}`,
      )
      .bind(userId, ...when.binds, beforeId(userId), at),
    all("DELETE FROM assistant_sign_ins WHERE user_id = ?1"),
    all("DELETE FROM extension_sign_ins WHERE user_id = ?1"),
    all("DELETE FROM bench_sign_ins WHERE user_id = ?1"),
    all("DELETE FROM admin_sign_ins WHERE admin_id = ?1"),
    all("DELETE FROM admin_sessions WHERE admin_id = ?1"),
  ];
}
