/**
 * A message from the admin to every member (#760, decision 1568): written in the portal and shown
 * at the top of the app until the member puts it away, or for ninety days. Nothing is e-mailed or
 * pushed. A member is shown what was sent since they joined, one at a time and the oldest first; a
 * paused account finds it when it is back.
 *
 * The words are the admin's own and are kept in `announcements` alone: the audit log has that a
 * message went, by its id, and how many accounts there were to read it.
 */
import {
  ANNOUNCEMENT_DAYS,
  ANNOUNCEMENT_TITLE_MAX,
  ANNOUNCEMENT_WORDS_MAX,
  type Announcement,
  AnnouncementInput,
  type PortalAnnouncements,
} from "@library/schema";
import type { Problem } from "./admin";
import { type Actor, auditRecord } from "./admin-audit";
import { newId, now } from "./util";

const DAY_MS = 86_400_000;
const SHOWN_MS = ANNOUNCEMENT_DAYS * DAY_MS;

/** The accounts a message is for: every one that is not on its way out. */
const READERS = "SELECT COUNT(*) AS n FROM users WHERE removal_at IS NULL";

/** The message the member has not put away yet, the oldest first; null when there is none. */
export async function announcementFor(
  db: D1Database,
  userId: string,
  at = now(),
): Promise<Announcement | null> {
  return db
    .prepare(
      `SELECT a.id, a.title, a.words, a.created_at AS createdAt
       FROM users u JOIN announcements a ON a.created_at > COALESCE(u.announced_at, u.created_at)
       WHERE u.id = ? AND a.created_at > ? AND a.withdrawn_at IS NULL
       ORDER BY a.created_at, a.id LIMIT 1`,
    )
    .bind(userId, at - SHOWN_MS)
    .first<Announcement>();
}

/** Puts a message away for the member, with what came before it. Safe to send twice, and late. */
export async function putAway(db: D1Database, userId: string, id: string): Promise<void> {
  await db
    .prepare(
      `UPDATE users SET announced_at = (SELECT created_at FROM announcements WHERE id = ?2)
       WHERE id = ?1
         AND COALESCE(announced_at, 0) < (SELECT created_at FROM announcements WHERE id = ?2)`,
    )
    .bind(userId, id)
    .run();
}

/** What was sent and is still kept, newest first, and when another can go. */
export async function listAnnouncements(db: D1Database, at = now()): Promise<PortalAnnouncements> {
  const [sent, readers] = await Promise.all([
    db
      .prepare(
        `SELECT id, title, words, created_at AS createdAt, withdrawn_at AS withdrawnAt
         FROM announcements WHERE created_at > ? ORDER BY created_at DESC, id LIMIT 100`,
      )
      .bind(at - SHOWN_MS)
      .all<PortalAnnouncements["sent"][number]>(),
    db.prepare(READERS).first<{ n: number }>(),
  ]);
  const last = sent.results.find((one) => one.withdrawnAt === null)?.createdAt ?? 0;
  return {
    sent: sent.results,
    members: readers?.n ?? 0,
    nextAt: last + DAY_MS > at ? last + DAY_MS : null,
  };
}

/**
 * Sends one, unless another went in the last twenty-four hours, which the statement checks. One
 * that was taken back does not count, so that a mistake can be put right at once.
 */
export async function announce(
  db: D1Database,
  actor: Actor,
  input: unknown,
  at = now(),
): Promise<{ id: string } | Problem> {
  const body = AnnouncementInput.safeParse(input);
  if (!body.success)
    return {
      error: `Write a title of at most ${ANNOUNCEMENT_TITLE_MAX} characters and a message of at most ${ANNOUNCEMENT_WORDS_MAX}.`,
      status: 400,
    };
  const id = newId();
  const none =
    "NOT EXISTS (SELECT 1 FROM announcements WHERE created_at > ? AND withdrawn_at IS NULL)";
  const readers = await db.prepare(READERS).first<{ n: number }>();
  const [, sent] = await db.batch([
    auditRecord(db, actor, "message.send", id, { after: { members: readers?.n ?? 0 } }, at, {
      sql: none,
      binds: [at - DAY_MS],
    }),
    db
      .prepare(
        `INSERT INTO announcements (id, title, words, created_at) SELECT ?, ?, ?, ? WHERE ${none}`,
      )
      .bind(id, body.data.title, body.data.words, at, at - DAY_MS),
  ]);
  return sent?.meta.changes === 1
    ? { id }
    : {
        error:
          "A message went less than a day ago. Members get one a day at most, unless you take that one back.",
        status: 409,
      };
}

/** Takes one back: nobody is shown it from now on, and its words are gone. */
export async function withdrawAnnouncement(
  db: D1Database,
  actor: Actor,
  id: string,
  at = now(),
): Promise<{ ok: true } | Problem> {
  const open = "SELECT 1 FROM announcements WHERE id = ? AND withdrawn_at IS NULL";
  const [, gone] = await db.batch([
    auditRecord(db, actor, "message.withdraw", id, {}, at, {
      sql: `EXISTS (${open})`,
      binds: [id],
    }),
    db
      .prepare(
        `UPDATE announcements SET withdrawn_at = ?, title = '', words = ''
         WHERE id = ? AND withdrawn_at IS NULL`,
      )
      .bind(at, id),
  ]);
  return gone?.meta.changes === 1
    ? { ok: true }
    : { error: "This message was taken back already, or is no longer kept.", status: 404 };
}
