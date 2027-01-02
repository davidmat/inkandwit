/**
 * Trying again what failed because something was away (milestone 21, decisions 1081 and 1082). The
 * queue's own tries are over within minutes; an outage lasts hours. So what they could not do is
 * tried again one, six and twenty-four hours after it failed:
 *
 * - a stage of an item that failed for a passing reason has the time on its job (`jobs.again_at`);
 * - a message without a job, or one the consumer could not even record the failure of, because the
 *   database was away, comes back from the queue's dead-letter queue and is kept in `dead_letters`.
 *
 * What still fails after that stays: an item says so to its member, who can press Retry, and a
 * message waits for the admin, who sends it again or deletes it on the portal's Health page.
 */
import type { DeadLetters } from "@library/schema";
import { type Actor, auditRecord } from "./admin-audit";
import type { JobMessage } from "./jobs";
import { Library, nextTry, type Stage } from "./library";
import { accountOpenIn, accountOpenSql } from "./members";
import { messageOf, type PipelineMessage } from "./pipeline";
import { registerOf } from "./store/database";
import { newId, now } from "./util";

/** Most stages, and most messages, sent again in one run of the step. */
const LIMIT = 50;

type Kept = PipelineMessage | JobMessage;

/** The statement that keeps a message, with the time it is sent again. */
const letter = (db: D1Database, id: string, body: Kept, at: number) =>
  db
    .prepare(
      // One of an account that is gone is not kept: nothing would delete it with the account.
      `INSERT OR IGNORE INTO dead_letters (id, user_id, kind, message, again_at, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6
       WHERE ?2 IS NULL OR EXISTS (SELECT 1 FROM users WHERE id = ?2)`,
    )
    .bind(
      id,
      "userId" in body ? body.userId : null,
      body.stage,
      JSON.stringify(body),
      // An admin's "Run now" is theirs to press again.
      body.stage === "job" ? null : nextTry(body.again ?? 0, at),
      at,
    );

/**
 * Keeps what arrives in the dead-letter queue. A failure here leaves it there for the next try:
 * every 15 minutes for two hours, then every hour, which a hundred retries make almost four days.
 * That is as long as the queue keeps a message at all.
 */
export async function keepDeadLetters(
  db: D1Database,
  messages: readonly Message<Kept>[],
): Promise<void> {
  for (const message of messages) {
    const { body } = message;
    const at = now();
    try {
      // By the message's own id: one delivered twice is kept once.
      await letter(db, message.id || newId(), body, at).run();
      message.ack();
    } catch (error) {
      console.error("could not keep a dead letter", body.stage, (error as Error).message);
      message.retry({ delaySeconds: (message.attempts <= 8 ? 15 : 60) * 60 });
    }
  }
}

/**
 * Sends a message that has no job, or keeps it for the step `stalled` to send in an hour when the
 * queue does not take it: nothing else would know that it is missing (#824). It never throws, as
 * what it is about was saved already.
 */
export async function sendOrKeep(
  env: Pick<Env, "DB" | "INGEST">,
  message: PipelineMessage & { userId: string },
): Promise<void> {
  try {
    await env.INGEST.send(message);
  } catch (error) {
    console.error("the queue took no message", message.stage, (error as Error).message);
    try {
      await letter(registerOf(env.DB), newId(), message, now()).run();
    } catch (lost) {
      console.error("could not keep a message", message.stage, (lost as Error).message);
    }
  }
}

interface LetterRow {
  id: string;
  message: string;
}

/** Sends kept messages, each first and then forgotten: one sent twice does no harm. */
async function send(
  env: Pick<Env, "DB" | "INGEST">,
  rows: LetterRow[],
  mark: (message: Kept) => Kept,
): Promise<number> {
  let sent = 0;
  for (const row of rows) {
    try {
      await env.INGEST.send(mark(JSON.parse(row.message) as Kept));
      await env.DB.prepare("DELETE FROM dead_letters WHERE id = ?").bind(row.id).run();
      sent++;
    } catch (error) {
      console.error("could not send a dead letter", row.id, (error as Error).message);
    }
  }
  return sent;
}

/** The step's part: the stages and the messages whose time has come. Safe to run twice. */
export async function tryAgain(
  env: Pick<Env, "DB" | "INGEST">,
  at = now(),
): Promise<{ again: number }> {
  let again = await stagesAgain(env, at);
  const { results: letters } = await env.DB.prepare(
    `SELECT id, message FROM dead_letters d WHERE again_at IS NOT NULL AND again_at <= ?
       AND ${accountOpenSql("d.user_id")} ORDER BY again_at LIMIT ${LIMIT}`,
  )
    .bind(at)
    .all<LetterRow>();
  again += await send(env, letters, (message) =>
    message.stage === "job" ? message : { ...message, again: (message.again ?? 0) + 1 },
  );
  return { again };
}

/**
 * The failed stages of the library `env.DB` holds whose time to be tried again has come: every
 * member's in the database, its one member's in a store (decision 1009).
 */
export async function stagesAgain(env: Pick<Env, "DB" | "INGEST">, at = now()): Promise<number> {
  let again = 0;
  const { results: jobs } = await env.DB.prepare(
    // A page that waits for the switch of page rendering has a way of its own (`unrendered.ts`).
    `SELECT j.user_id, j.item_id, j.stage, j.target_id, j.again FROM jobs j
     JOIN items i ON i.id = j.item_id AND i.user_id = j.user_id AND i.deleted_at IS NULL
     WHERE j.again_at IS NOT NULL AND j.again_at <= ? AND j.status = 'failed'
       AND j.unrendered_at IS NULL AND ${accountOpenIn(env.DB, "j.user_id")}
     ORDER BY j.again_at LIMIT ${LIMIT}`,
  )
    .bind(at)
    .all<{ user_id: string; item_id: string; stage: Stage; target_id: string; again: number }>();
  for (const job of jobs) {
    try {
      const library = new Library(env.DB, job.user_id);
      if (!(await library.reopenFailed(job.item_id, job.stage, job.target_id, at))) continue;
      // Should this not be sent, the job is queued and stalled, and the sweep finds it.
      await env.INGEST.send({
        ...messageOf(job.user_id, job.item_id, job.stage, job.target_id),
        again: job.again,
      });
      again++;
    } catch (error) {
      console.error("could not try a stage again", job.stage, (error as Error).message);
    }
  }
  return again;
}

/** For the portal: how many messages are kept, by kind. What is in them is a member's. */
export async function deadLetters(db: D1Database): Promise<DeadLetters[]> {
  const { results } = await db
    .prepare(
      `SELECT kind, COUNT(*) AS count, SUM(again_at IS NULL) AS stuck, MIN(created_at) AS oldest,
         MAX(created_at) AS newest FROM dead_letters GROUP BY kind ORDER BY kind`,
    )
    .all<DeadLetters>();
  return results;
}

const NONE_LEFT = { error: "There are no messages of that kind any more.", status: 404 as const };
const NONE_STUCK = { error: "None of that kind waits for you any more.", status: 404 as const };
const COUNT_OF_KIND = "(SELECT COUNT(*) FROM dead_letters WHERE kind = ?)";
const STUCK_OF_KIND = "(SELECT COUNT(*) FROM dead_letters WHERE kind = ? AND again_at IS NULL)";

/** The record of an admin's answer to the messages of a kind; only while there are any. */
const answered = (db: D1Database, actor: Actor, action: string, kind: string, count: string) =>
  auditRecord(
    db,
    actor,
    action,
    kind,
    { beforeSql: { sql: `json_object('kept', ${count})`, binds: [kind] } },
    now(),
    { sql: `${count} > 0`, binds: [kind] },
  );

/** Sends the kept messages of a kind again, as if for the first time, up to a hundred. */
export async function resendDeadLetters(
  env: Pick<Env, "DB" | "INGEST">,
  actor: Actor,
  kind: string,
): Promise<{ count: number } | typeof NONE_LEFT> {
  const asked = await answered(env.DB, actor, "letters.resend", kind, COUNT_OF_KIND).run();
  if (!asked.meta.changes) return NONE_LEFT;
  const { results } = await env.DB.prepare(
    // The queue would drop one of a paused account unread: it stays until the account is resumed.
    `SELECT id, message FROM dead_letters d
     WHERE kind = ? AND (d.user_id IS NULL OR ${accountOpenSql("d.user_id")})
     ORDER BY created_at LIMIT 100`,
  )
    .bind(kind)
    .all<LetterRow>();
  const count = await send(env, results, (message) => {
    if (message.stage === "job") return message;
    const { again: _, ...first } = message;
    return first as PipelineMessage;
  });
  return { count };
}

/** Deletes the messages of a kind that wait for the admin; one still tried by itself stays. */
export async function dropDeadLetters(
  db: D1Database,
  actor: Actor,
  kind: string,
): Promise<{ count: number } | typeof NONE_STUCK> {
  const [, gone] = await db.batch([
    answered(db, actor, "letters.drop", kind, STUCK_OF_KIND),
    db.prepare("DELETE FROM dead_letters WHERE kind = ? AND again_at IS NULL").bind(kind),
  ]);
  return gone?.meta.changes ? { count: gone.meta.changes } : NONE_STUCK;
}
