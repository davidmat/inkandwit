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
 * Everything the portal reads of a library is read here, through a share that is open as the
 * statement runs. Each read of one share is written to the audit log by the share's id.
 */

import { contentText, snapToCharacter } from "@library/reader/text";
import type { Block } from "@library/schema";
import {
  type ItemReport,
  type PortalReport,
  type PortalReportDetail,
  REPORT_COPY_MAX,
  REPORT_DAYS,
  REPORT_TEXT_MAX,
  type ReportCopy,
  type ReportStage,
} from "@library/schema";
import { Activities } from "./activity";
import { type Actor, auditRecord } from "./admin-audit";
import { newId, now } from "./util";

const DAY_MS = 86_400_000;

/** How long a share lasts. */
export const REPORT_MS = REPORT_DAYS * DAY_MS;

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

/** The item's share while it is open; "missing" when the item is not the member's. */
export async function itemReport(
  db: D1Database,
  userId: string,
  itemId: string,
  at = now(),
): Promise<ItemReport | null | "missing"> {
  if (!(await ownItem(db, userId, itemId))) return "missing";
  const row = await openRow(db, userId, itemId, at);
  return row ? toReport(row) : null;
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
      db
        .prepare(
          `INSERT INTO reports (id, user_id, item_id, note, activity_id, created_at, updated_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, userId, itemId, note, activity.id, at, at, at + REPORT_MS),
      ...activity.statements,
    ]);
  } catch (error) {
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
  return "ended";
}

/**
 * Deletes the shares that are over: stopped by their member, or thirty days old. Across every
 * account on purpose, as a step of the schedule. Safe to run twice.
 */
export async function endExpiredReports(db: D1Database, at = now()): Promise<number> {
  const done = await db
    .prepare("DELETE FROM reports WHERE ended_at IS NOT NULL OR expires_at <= ?")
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

/** How many pages are shared with the admin now. */
export async function openReports(db: D1Database, at = now()): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS n ${SHARED}`).bind(at).first<{ n: number }>();
  return row?.n ?? 0;
}

/** The pages shared with the admin now, newest first. */
export async function listReports(db: D1Database, at = now()): Promise<PortalReport[]> {
  const { results } = await db
    .prepare(`SELECT ${SHARED_COLUMNS} ${SHARED} ORDER BY r.created_at DESC, r.id LIMIT 200`)
    .bind(at)
    .all<SharedRow>();
  return results.map(toPortalReport);
}

async function sharedRow(db: D1Database, id: string, at: number): Promise<SharedRow | null> {
  return db
    .prepare(`SELECT ${SHARED_COLUMNS} ${SHARED} AND r.id = ?`)
    .bind(at, id)
    .first<SharedRow>();
}

const NOT_SHARED = { error: "This page is not shared, or no longer." };

/** The start of a text, as much as the portal shows, never ending on half a character. */
const cut = (text: string) =>
  text.length > REPORT_TEXT_MAX ? text.slice(0, snapToCharacter(text, REPORT_TEXT_MAX, -1)) : text;

/**
 * One shared page with what went wrong on it, for an admin. The read is written to the audit log
 * by the share's id, in the batch that notes the first time the share was opened.
 */
export async function readReport(
  db: D1Database,
  actor: Actor,
  id: string,
  at = now(),
): Promise<PortalReportDetail | { error: string }> {
  const row = await sharedRow(db, id, at);
  if (!row) return NOT_SHARED;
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
  await db.batch([
    db
      .prepare(
        "UPDATE reports SET opened_at = ?, updated_at = ? WHERE user_id = ? AND id = ? AND opened_at IS NULL",
      )
      .bind(at, at, row.user_id, row.id),
    auditRecord(db, actor, "report.read", row.id, {}, at),
  ]);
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
  env: Pick<Env, "DB" | "SNAPSHOTS">,
  actor: Actor,
  id: string,
  at = now(),
): Promise<ReportCopy | { error: string }> {
  const row = await sharedRow(env.DB, id, at);
  if (!row) return NOT_SHARED;
  const copy = await env.DB.prepare(
    `SELECT r2_key, content_type, size FROM snapshots
     WHERE user_id = ? AND item_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1`,
  )
    .bind(row.user_id, row.item_id)
    .first<{ r2_key: string; content_type: string; size: number }>();
  if (!copy) return { error: "No copy of this page was kept." };
  if (copy.size > REPORT_COPY_MAX)
    return { error: "The saved copy is too large to hand out here." };
  await auditRecord(env.DB, actor, "report.copy", row.id, {}, at).run();
  const object = await env.SNAPSHOTS.get(copy.r2_key);
  if (!object) return { error: "The saved copy is no longer stored." };
  return { contentType: copy.content_type, bytes: await object.arrayBuffer() };
}
