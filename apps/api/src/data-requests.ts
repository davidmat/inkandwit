/**
 * Data requests (milestone 20, criterion 7; decision 966; docs/accounts.md): a member asks, in
 * Membership, for something about the data kept about them that the app does not let them do by
 * themselves. The admin sees it in the portal with the day it is due, a month after it was asked
 * as the regulation wants, and answers in words. The member reads the answer in Membership, and a
 * message without any of it tells them that it is there.
 *
 * What is asked for is done by hand: an answer changes nothing by itself. The audit log has that
 * a request was answered, by the ids of the request and of its member, and never a word of it.
 */
import {
  type AskDataRequest,
  DATA_REQUESTS_OPEN_MAX,
  type DataRequest,
  type DataRequestKind,
  type PortalDataRequest,
} from "@library/schema";
import { contactOf } from "./account-email";
import type { Problem } from "./admin";
import { type Actor, auditRecord } from "./admin-audit";
import { dataAnswerMail, sendMail } from "./mail";
import { newId, now } from "./util";

/** A month later, on the same day; the last day of the month where that day does not exist. */
export function dueAt(asked: number): number {
  const due = new Date(asked);
  const day = due.getUTCDate();
  due.setUTCMonth(due.getUTCMonth() + 1);
  if (due.getUTCDate() !== day) due.setUTCDate(0);
  return due.getTime();
}

interface Row {
  id: string;
  kind: DataRequestKind;
  words: string;
  created_at: number;
  due_at: number;
  answer: string | null;
  answered_at: number | null;
}

const COLUMNS = "id, kind, words, created_at, due_at, answer, answered_at";

const shown = (row: Row): DataRequest => ({
  id: row.id,
  kind: row.kind,
  words: row.words,
  createdAt: row.created_at,
  dueAt: row.due_at,
  answer: row.answer,
  answeredAt: row.answered_at,
});

/** A member's own requests, newest first. */
export async function myDataRequests(db: D1Database, userId: string): Promise<DataRequest[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM data_requests WHERE user_id = ? ORDER BY created_at DESC, id LIMIT 100`,
    )
    .bind(userId)
    .all<Row>();
  return results.map(shown);
}

/** Keeps a request; only so many of a member's wait at once, counted in the same statement. */
export async function askDataRequest(
  db: D1Database,
  userId: string,
  asked: AskDataRequest,
  at = now(),
): Promise<DataRequest | Problem> {
  // What to correct, delete or stop using cannot be done without saying which.
  if (!asked.words && asked.kind !== "access")
    return { error: "Say what it is about, so that it can be done.", status: 400 };
  const id = newId();
  const kept = await db
    .prepare(
      `INSERT INTO data_requests (id, user_id, kind, words, created_at, due_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE (
         SELECT COUNT(*) FROM data_requests WHERE user_id = ?2 AND answered_at IS NULL) < ?7
       RETURNING ${COLUMNS}`,
    )
    .bind(id, userId, asked.kind, asked.words, at, dueAt(at), DATA_REQUESTS_OPEN_MAX)
    .first<Row>();
  return kept
    ? shown(kept)
    : {
        error: `${DATA_REQUESTS_OPEN_MAX} of your requests wait for an answer. Ask again once one is answered.`,
        status: 409,
      };
}

/** Every member's requests for the portal: those that wait, the first due first, then answers. */
export async function listDataRequests(db: D1Database, at = now()): Promise<PortalDataRequest[]> {
  const { results } = await db
    .prepare(
      `SELECT r.id, r.kind, r.words, r.created_at, r.due_at, r.answer, r.answered_at,
         u.id AS member, u.name
       FROM data_requests r JOIN users u ON u.id = r.user_id
       ORDER BY r.answered_at IS NOT NULL, CASE WHEN r.answered_at IS NULL THEN r.due_at END,
         r.answered_at DESC, r.id LIMIT 200`,
    )
    .all<Row & { member: string; name: string }>();
  return results.map((row) => ({
    ...shown(row),
    member: { id: row.member, name: row.name },
    overdue: row.answered_at === null && row.due_at <= at,
  }));
}

/** How many wait, and how many of them are past their day. */
export async function waitingDataRequests(
  db: D1Database,
  at = now(),
): Promise<{ waiting: number; overdue: number }> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS waiting, COALESCE(SUM(due_at <= ?), 0) AS overdue
       FROM data_requests WHERE answered_at IS NULL`,
    )
    .bind(at)
    .first<{ waiting: number; overdue: number }>();
  return row ?? { waiting: 0, overdue: 0 };
}

const ANSWERED: Problem = {
  error: "This request is gone or was answered already.",
  status: 404,
};

/** Keeps the admin's answer, once, with its audit record, and tells the member it is there. */
export async function answerDataRequest(
  env: Env,
  actor: Actor,
  id: string,
  answer: string,
  at = now(),
): Promise<{ ok: true } | Problem> {
  const request = await env.DB.prepare(
    "SELECT user_id FROM data_requests WHERE id = ? AND answered_at IS NULL",
  )
    .bind(id)
    .first<{ user_id: string }>();
  if (!request) return ANSWERED;
  const [, kept] = await env.DB.batch([
    // Ids only: neither what was asked nor what was answered (decision 800).
    auditRecord(env.DB, actor, "data.answer", id, { after: { member: request.user_id } }, at, {
      sql: "EXISTS (SELECT 1 FROM data_requests WHERE id = ? AND answered_at IS NULL)",
      binds: [id],
    }),
    env.DB.prepare(
      `UPDATE data_requests SET answer = ?, answered_at = ?
       WHERE id = ? AND user_id = ? AND answered_at IS NULL`,
    ).bind(answer, at, id, request.user_id),
  ]);
  if (kept?.meta.changes !== 1) return ANSWERED;
  const to = await contactOf(env.DB, request.user_id);
  if (to) await sendMail(env, dataAnswerMail(to));
  return { ok: true };
}
