/**
 * Report a problem (milestone 19, criterion 19; decisions 763 and 847; docs/admin-portal.md).
 *
 * The admin sees nothing of a library. To have one page looked at, its member shares it: the
 * item's address and its saved copy, for thirty days. A share is a row of `reports`, and a line
 * of the member's activity log, written in one batch. It ends when the thirty days are over, when
 * its member stops it (from the item, or with Undo in the activity log) or when the page is
 * deleted for good. A stopped share is marked, and the schedule deletes its row with those that
 * ran out. A page in Deleted is not shown while it is there.
 *
 * The admin ends a share by answering it (#758): the row then holds the answer and not the note,
 * and stays for thirty days, for the member to read on the page they reported.
 *
 * Everything the portal reads of a library is read here, through a share that is open as the
 * statement runs. Each read of one share is written to the audit log by the share's id.
 */

import { contentText, snapToCharacter } from "@library/reader/text";
import type { Block, Failed } from "@library/schema";
import {
  type ItemReport,
  type ItemReportAnswer,
  type ItemReportState,
  type PortalReport,
  type PortalReportDetail,
  REPORT_ANSWER_DAYS,
  REPORT_ANSWER_MAX,
  REPORT_COPY_MAX,
  REPORT_DAYS,
  REPORT_TEXT_MAX,
  type ReportAnswer,
  type ReportCopy,
  ReportDone,
  type ReportStage,
} from "@library/schema";
import { Activities } from "./activity";
import { type Actor, auditRecord } from "./admin-audit";
import { registerOf } from "./store/database";
import { libraryOf } from "./store/remote";
import { newId, now } from "./util";

const DAY_MS = 86_400_000;

/** How long a share lasts. */
export const REPORT_MS = REPORT_DAYS * DAY_MS;

/** How long an answer can be read. */
export const REPORT_ANSWER_MS = REPORT_ANSWER_DAYS * DAY_MS;

interface ReportRow {
  id: string;
  note: string;
  activity_id: string;
  created_at: number;
  expires_at: number;
  opened_at: number | null;
}

const toReport = (row: ReportRow): ItemReport => ({
  id: row.id,
  note: row.note,
  createdAt: row.created_at,
  until: row.expires_at,
  openedAt: row.opened_at,
});

/** The member's item as a report needs it; null when it is not theirs or is in Deleted. */
async function ownItem(
  db: D1Database,
  userId: string,
  itemId: string,
): Promise<{ title: string | null; url: string } | null> {
  return db
    .prepare("SELECT title, url FROM items WHERE user_id = ? AND id = ? AND deleted_at IS NULL")
    .bind(userId, itemId)
    .first<{ title: string | null; url: string }>();
}

async function openRow(
  db: D1Database,
  userId: string,
  itemId: string,
  at: number,
): Promise<ReportRow | null> {
  return db
    .prepare(
      `SELECT id, note, activity_id, created_at, expires_at, opened_at FROM reports
       WHERE user_id = ? AND item_id = ? AND ended_at IS NULL AND expires_at > ?`,
    )
    .bind(userId, itemId, at)
    .first<ReportRow>();
}

/**
 * Takes a share's mark out of the register, for a library in a store of its own (decision 1153).
 * A mark that stays is no harm (the portal shows what the store says is shared), so a failure
 * here never fails what the member did.
 */
export async function unmark(db: D1Database, userId: string, id: string): Promise<void> {
  const register = registerOf(db);
  if (register === db) return;
  try {
    await register
      .prepare("DELETE FROM report_marks WHERE user_id = ? AND id = ?")
      .bind(userId, id)
      .run();
  } catch (error) {
    console.error("A share's mark was not taken away", error);
  }
}

/** The admin's answer to the item's last share, while it is kept. */
async function answerTo(
  db: D1Database,
  userId: string,
  itemId: string,
  at: number,
): Promise<ItemReportAnswer | null> {
  const row = await db
    .prepare(
      `SELECT answer, answer_words, answered_at FROM reports
       WHERE user_id = ? AND item_id = ? AND answered_at > ? ORDER BY answered_at DESC LIMIT 1`,
    )
    .bind(userId, itemId, at - REPORT_ANSWER_MS)
    .first<{ answer: ReportAnswer; answer_words: string | null; answered_at: number }>();
  return row && { answer: row.answer, words: row.answer_words, answeredAt: row.answered_at };
}

/** The item's share while it is open, or the answer to its last; "missing" when it is not theirs. */
export async function itemReport(
  db: D1Database,
  userId: string,
  itemId: string,
  at = now(),
): Promise<ItemReportState | "missing"> {
  if (!(await ownItem(db, userId, itemId))) return "missing";
  const row = await openRow(db, userId, itemId, at);
  return row
    ? { report: toReport(row), answered: null }
    : { report: null, answered: await answerTo(db, userId, itemId, at) };
}

/**
 * Shares the item with the admin for thirty days, with the member's words about what is wrong.
 * A page already shared stays as it was shared: its thirty days do not start again.
 */
export async function reportItem(
  db: D1Database,
  userId: string,
  itemId: string,
  note: string,
  at = now(),
): Promise<ItemReport | "missing"> {
  const item = await ownItem(db, userId, itemId);
  if (!item) return "missing";
  const open = await openRow(db, userId, itemId, at);
  if (open) return toReport(open);
  const id = newId();
  // A library in a store of its own tells the register where the share is, before it is made:
  // a mark with no share behind it shows nothing, and a share with no mark would never be found.
  const register = registerOf(db);
  if (register !== db)
    await register
      .prepare("INSERT INTO report_marks (id, user_id, expires_at) VALUES (?, ?, ?)")
      .bind(id, userId, at + REPORT_MS)
      .run();
  const activity = new Activities(db, userId).record(
    {
      role: "owner",
      action: "report_problem",
      targetType: "item",
      targetId: itemId,
      summary: `Shared “${item.title?.trim() || item.url}” with the admin for ${REPORT_DAYS} days`,
      reason: note || "To have a problem with it looked at.",
      undo: [{ op: "end_share", table: "reports", id }],
    },
    at,
  );
  try {
    await db.batch([
      // A share that ran out and was not swept yet makes way: one open row an item.
      db
        .prepare(
          `UPDATE reports SET ended_at = expires_at, note = '', updated_at = ?
           WHERE user_id = ? AND item_id = ? AND ended_at IS NULL AND expires_at <= ?`,
        )
        .bind(at, userId, itemId, at),
      // What was answered before is about the share this one follows.
      db
        .prepare(
          "DELETE FROM reports WHERE user_id = ? AND item_id = ? AND answered_at IS NOT NULL",
        )
        .bind(userId, itemId),
      db
        .prepare(
          `INSERT INTO reports (id, user_id, item_id, note, activity_id, created_at, updated_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, userId, itemId, note, activity.id, at, at, at + REPORT_MS),
      ...activity.statements,
    ]);
  } catch (error) {
    await unmark(db, userId, id);
    // Two reports of one page at once: the second finds the first one's share.
    const first = await openRow(db, userId, itemId, at);
    if (first) return toReport(first);
    throw error;
  }
  return {
    id,
    note,
    createdAt: at,
    until: at + REPORT_MS,
    openedAt: null,
  };
}

/**
 * Stops sharing the item. It is the undo of the activity log's line, so the log says that the
 * share was taken back; "missing" when the item is not the member's.
 */
export async function endItemReport(
  db: D1Database,
  userId: string,
  itemId: string,
  at = now(),
): Promise<"ended" | "none" | "missing"> {
  if (!(await ownItem(db, userId, itemId))) return "missing";
  const row = await openRow(db, userId, itemId, at);
  if (!row) return "none";
  const undone = await new Activities(db, userId).undo(row.activity_id);
  // A line already undone left its share open only if something went wrong: stop it anyway.
  if (undone === "missing" || undone === "already" || undone === "gone")
    await db
      .prepare(
        "UPDATE reports SET ended_at = ?, note = '', updated_at = ? WHERE user_id = ? AND id = ? AND ended_at IS NULL",
      )
      .bind(at, at, userId, row.id)
      .run();
  await unmark(db, userId, row.id);
  return "ended";
}

/**
 * Deletes the shares that are over: stopped by their member, thirty days old, or answered thirty
 * days ago. Across every account on purpose, as a step of the schedule. Safe to run twice.
 */
export async function endExpiredReports(db: D1Database, at = now()): Promise<number> {
  const done = await db
    .prepare(
      `DELETE FROM reports
       WHERE (answered_at IS NULL AND (ended_at IS NOT NULL OR expires_at <= ?)) OR answered_at <= ?`,
    )
    .bind(at, at - REPORT_ANSWER_MS)
    .run();
  return done.meta.changes ?? 0;
}

/** Deletes the marks of shares that ran out. A step of the schedule, safe to run twice. */
export async function forgetReportMarks(register: D1Database, at = now()): Promise<number> {
  const done = await register
    .prepare("DELETE FROM report_marks WHERE expires_at <= ?")
    .bind(at)
    .run();
  return done.meta.changes ?? 0;
}

/**
 * SQL: the shares the portal may read at `?`, as `r` with its item `i` and its member `u`. Open,
 * of a page that is not in Deleted, of an account that is not on its way out.
 */
const SHARED = `FROM reports r
  JOIN users u ON u.id = r.user_id AND u.removal_at IS NULL
  JOIN items i ON i.id = r.item_id AND i.user_id = r.user_id AND i.deleted_at IS NULL
  WHERE r.ended_at IS NULL AND r.expires_at > ?`;

interface SharedRow {
  id: string;
  user_id: string;
  item_id: string;
  member_name: string;
  note: string;
  created_at: number;
  expires_at: number;
  opened_at: number | null;
  url: string;
  title: string | null;
  type: string;
  status: string;
  error: string | null;
}

const SHARED_COLUMNS = `r.id, r.user_id, r.item_id, u.name AS member_name, r.note, r.created_at,
  r.expires_at, r.opened_at, i.url, i.title, i.type, i.status, i.error`;

const toPortalReport = (row: SharedRow): PortalReport => ({
  id: row.id,
  member: { id: row.user_id, name: row.member_name },
  createdAt: row.created_at,
  until: row.expires_at,
  openedAt: row.opened_at,
  note: row.note,
  url: row.url,
  title: row.title,
  type: row.type,
  status: row.status,
});

/**
 * The same, asked of one library in a store of its own: the store has no `users`, so the mark in
 * the register says whose the share is, and the account is asked there (`MARKED`).
 */
const SHARED_IN_STORE = `SELECT r.id, r.user_id, r.item_id, r.note, r.created_at, r.expires_at,
    r.opened_at, i.url, i.title, i.type, i.status, i.error
  FROM reports r
  JOIN items i ON i.id = r.item_id AND i.user_id = r.user_id AND i.deleted_at IS NULL
  WHERE r.user_id = ? AND r.id = ? AND r.ended_at IS NULL AND r.expires_at > ?`;

/** SQL: the marks of shares in stores at `?`, of accounts that are not on their way out. */
const MARKED = `FROM report_marks m
  JOIN users u ON u.id = m.user_id AND u.removal_at IS NULL AND u.store = 'own'
  WHERE m.expires_at > ?`;

/** The most shares the portal lists, and so the most stores one page of it asks. */
const REPORTS_MAX = 200;

type Reach = Pick<Env, "DB" | "MEMBER_STORE" | "ENVIRONMENT">;
interface Mark {
  id: string;
  user_id: string;
  member_name: string;
}
/** A share with the library it is in. */
interface Found {
  row: SharedRow;
  library: D1Database;
}

/** What the store a mark names says of the share now; null when it is no longer shared. */
async function behind(env: Reach, mark: Mark, at: number): Promise<Found | null> {
  const library = libraryOf(env, mark.user_id, "own");
  try {
    const row = await library
      .prepare(SHARED_IN_STORE)
      .bind(mark.user_id, mark.id, at)
      .first<Omit<SharedRow, "member_name">>();
    return row ? { row: { ...row, member_name: mark.member_name }, library } : null;
  } catch (error) {
    // A store that is away shows nothing for now, and holds up no other member's share.
    console.error("A store did not answer for its share", error);
    return null;
  }
}

/** The shares in stores of their own, newest first: each mark, asked of its store. */
async function sharedInStores(env: Reach, at: number): Promise<SharedRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT m.id, m.user_id, u.name AS member_name ${MARKED}
     ORDER BY m.expires_at DESC, m.id LIMIT ${REPORTS_MAX}`,
  )
    .bind(at)
    .all<Mark>();
  const found = await Promise.all(results.map((mark) => behind(env, mark, at)));
  return found.flatMap((share) => (share ? [share.row] : []));
}

/**
 * How many pages are shared with the admin now. The shares in stores are counted by their marks,
 * and no store is asked: this is on the portal's first page, which must not wake a store for
 * every share, nor wait for one that is away. So it can say one more than the list shows, for a
 * share whose page went to Deleted, until the share runs out.
 */
export async function openReports(env: Pick<Env, "DB">, at = now()): Promise<number> {
  const [here, marked] = await env.DB.batch<{ n: number }>([
    env.DB.prepare(`SELECT COUNT(*) AS n ${SHARED}`).bind(at),
    env.DB.prepare(`SELECT COUNT(*) AS n ${MARKED}`).bind(at),
  ]);
  return (here?.results[0]?.n ?? 0) + (marked?.results[0]?.n ?? 0);
}

/** The pages shared with the admin now, newest first. */
export async function listReports(env: Reach, at = now()): Promise<PortalReport[]> {
  const { results } = await env.DB.prepare(
    `SELECT ${SHARED_COLUMNS} ${SHARED} ORDER BY r.created_at DESC, r.id LIMIT ${REPORTS_MAX}`,
  )
    .bind(at)
    .all<SharedRow>();
  return [...results, ...(await sharedInStores(env, at))]
    .sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? -1 : 1))
    .slice(0, REPORTS_MAX)
    .map(toPortalReport);
}

/** What one member shares with the admin now, newest first: when, and never which page. */
export async function memberReports(
  env: Reach,
  userId: string,
  at = now(),
): Promise<{ id: string; createdAt: number; openedAt: number | null }[]> {
  const [here, marks] = await Promise.all([
    env.DB.prepare(`SELECT ${SHARED_COLUMNS} ${SHARED} AND r.user_id = ? LIMIT ${REPORTS_MAX}`)
      .bind(at, userId)
      .all<SharedRow>(),
    env.DB.prepare(
      `SELECT m.id, m.user_id, u.name AS member_name ${MARKED} AND m.user_id = ? LIMIT ${REPORTS_MAX}`,
    )
      .bind(at, userId)
      .all<Mark>(),
  ]);
  const there = await Promise.all(marks.results.map((mark) => behind(env, mark, at)));
  return [...here.results, ...there.flatMap((share) => (share ? [share.row] : []))]
    .sort((a, b) => b.created_at - a.created_at)
    .map((row) => ({ id: row.id, createdAt: row.created_at, openedAt: row.opened_at }));
}

/** One share that is open now, with the library it is in: the database, or its member's store. */
async function sharedRow(env: Reach, id: string, at: number): Promise<Found | null> {
  const row = await env.DB.prepare(`SELECT ${SHARED_COLUMNS} ${SHARED} AND r.id = ?`)
    .bind(at, id)
    .first<SharedRow>();
  if (row) return { row, library: env.DB };
  const mark = await env.DB.prepare(
    `SELECT m.id, m.user_id, u.name AS member_name ${MARKED} AND m.id = ?`,
  )
    .bind(at, id)
    .first<Mark>();
  return mark ? behind(env, mark, at) : null;
}

const NOT_SHARED: Failed = {
  error: "This page is not shared, or no longer.",
  kind: "missing",
};

/** The start of a text, as much as the portal shows, never ending on half a character. */
const cut = (text: string) =>
  text.length > REPORT_TEXT_MAX ? text.slice(0, snapToCharacter(text, REPORT_TEXT_MAX, -1)) : text;

/**
 * One shared page with what went wrong on it, for an admin. The read is written to the audit log
 * by the share's id, in the batch that notes the first time the share was opened.
 */
export async function readReport(
  env: Reach,
  actor: Actor,
  id: string,
  at = now(),
): Promise<PortalReportDetail | Failed> {
  const found = await sharedRow(env, id, at);
  if (!found) return NOT_SHARED;
  const { row, library: db } = found;
  const [stages, copy, content] = await Promise.all([
    db
      .prepare(
        `SELECT stage, status, attempts, error FROM jobs WHERE user_id = ? AND item_id = ?
         ORDER BY created_at, stage`,
      )
      .bind(row.user_id, row.item_id)
      .all<ReportStage>(),
    db
      .prepare(
        `SELECT capture_method, content_type, size, created_at FROM snapshots
         WHERE user_id = ? AND item_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1`,
      )
      .bind(row.user_id, row.item_id)
      .first<{
        capture_method: "client" | "server";
        content_type: string;
        size: number;
        created_at: number;
      }>(),
    db
      .prepare(
        `SELECT blocks, extractor_name, extractor_version, quality FROM contents
         WHERE user_id = ? AND item_id = ? AND deleted_at IS NULL`,
      )
      .bind(row.user_id, row.item_id)
      .first<{
        blocks: string;
        extractor_name: string;
        extractor_version: string;
        quality: number;
      }>(),
  ]);
  const text = content ? contentText(JSON.parse(content.blocks) as Block[]) : null;
  const opened = db
    .prepare(
      "UPDATE reports SET opened_at = ?, updated_at = ? WHERE user_id = ? AND id = ? AND opened_at IS NULL",
    )
    .bind(at, at, row.user_id, row.id);
  const audit = auditRecord(env.DB, actor, "report.read", row.id, {}, at);
  if (db === env.DB) await db.batch([opened, audit]);
  else {
    // The share is in a store: the record first, so that nothing is shown without it, and the
    // member's "opened" after, which a store that fails here leaves for the next reading.
    await audit.run();
    await opened.run();
  }
  return {
    ...toPortalReport({ ...row, opened_at: row.opened_at ?? at }),
    itemError: row.error,
    stages: stages.results,
    copy: copy
      ? {
          method: copy.capture_method,
          contentType: copy.content_type,
          size: copy.size,
          savedAt: copy.created_at,
        }
      : null,
    extraction: content
      ? {
          extractor: content.extractor_name,
          version: content.extractor_version,
          quality: content.quality,
        }
      : null,
    text: text === null ? null : cut(text),
    textCut: text !== null && text.length > REPORT_TEXT_MAX,
  };
}

/**
 * A shared page's saved copy, for an admin to download. Recorded in the audit log by the share's
 * id before the copy is read, so that it is never handed out without its record.
 */
export async function readReportCopy(
  env: Reach & Pick<Env, "SNAPSHOTS">,
  actor: Actor,
  id: string,
  at = now(),
): Promise<ReportCopy | Failed> {
  const found = await sharedRow(env, id, at);
  if (!found) return NOT_SHARED;
  const { row, library } = found;
  const copy = await library
    .prepare(
      `SELECT r2_key, content_type, size FROM snapshots
     WHERE user_id = ? AND item_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(row.user_id, row.item_id)
    .first<{ r2_key: string; content_type: string; size: number }>();
  if (!copy) return { error: "No copy of this page was kept.", kind: "missing" };
  if (copy.size > REPORT_COPY_MAX)
    return { error: "The saved copy is too large to hand out here.", kind: "refused" };
  await auditRecord(env.DB, actor, "report.copy", row.id, {}, at).run();
  const object = await env.SNAPSHOTS.get(copy.r2_key);
  if (!object) return { error: "The saved copy is no longer stored.", kind: "missing" };
  return { contentType: copy.content_type, bytes: await object.arrayBuffer() };
}

/**
 * Ends a share with the admin's answer (#758). From then on the page is the member's alone again:
 * the note goes, as when they stop the share themselves, and the answer stays for them to read.
 * The record names the share and holds nothing of the answer.
 */
export async function answerReport(
  env: Reach,
  actor: Actor,
  id: string,
  input: unknown,
  at = now(),
): Promise<{ ok: true } | Failed> {
  const body = ReportDone.safeParse(input);
  if (!body.success)
    return {
      error: `Choose an answer, with at most ${REPORT_ANSWER_MAX} characters of your own.`,
      kind: "refused",
    };
  const found = await sharedRow(env, id, at);
  if (!found) return NOT_SHARED;
  const { row, library } = found;
  const { answer, words } = body.data;
  const end = library
    .prepare(
      `UPDATE reports SET ended_at = ?1, note = '', updated_at = ?1, answer = ?2, answer_words = ?3,
         answered_at = ?1
       WHERE user_id = ?4 AND id = ?5 AND ended_at IS NULL`,
    )
    .bind(at, answer, words || null, row.user_id, row.id);
  let ended: D1Result | undefined;
  if (library === env.DB) {
    const record = auditRecord(env.DB, actor, "report.done", row.id, {}, at, {
      sql: "EXISTS (SELECT 1 FROM reports WHERE id = ? AND ended_at IS NULL)",
      binds: [row.id],
    });
    [, ended] = await library.batch([record, end]);
  } else {
    // In a store the record goes first, as it does for a reading.
    await auditRecord(env.DB, actor, "report.done", row.id, {}, at).run();
    ended = await end.run();
    await unmark(library, row.user_id, row.id);
  }
  return ended?.meta.changes === 1 ? { ok: true } : NOT_SHARED;
}
