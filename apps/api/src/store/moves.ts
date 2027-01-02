/**
 * The mover: a member's library goes from the shared database into the member's own store
 * (decisions 998 and 1158, `docs/member-stores.md`, "The mover, as built").
 *
 * A move is a row of `store_moves` in the register and a message of the queue, `move`, that does
 * a part and sends itself again:
 *
 * 1. `asked`: the account's `store` becomes `moving`, which closes its library to every change
 *    (decision 1157), and the store is emptied of whatever an earlier try left.
 * 2. `waiting`: until the work that began before the library closed has ended.
 * 3. `copying`: the rows, table by table, each after the tables it points to.
 * 4. `checking`: each table is read again in both places and the count of its rows and a sum
 *    over every value are compared. A difference begins the copy again. A table too large for
 *    one step is gone on with in the next: the sums so far and the row reached are in the row.
 * 5. One batch of the database then turns `store` to `own`. The statement that turns it counts
 *    every table once more, so rows that came or went since the comparison leave the flag as it
 *    was, and the copy begins again.
 * 6. `leaving`: the member's rows here are deleted, some at a time. From the turn on the move
 *    can only end done: nothing gives the library back to the database.
 *
 * A store that says a library lives in it (`holds`, decision 1159) is never written to or
 * emptied, whatever the register says of the account: the register may have been put back to a
 * moment before the move ended, and the store is then the only place the library is. Such a move
 * ends failed, with neither copy changed (decision 1500).
 *
 * Nothing here reads a library's words into a log or the row: the row holds numbers.
 */
import { MOVE_FAILURES, type MoveFailure } from "@library/schema";
import { MEMBER_TABLES } from "../account-removal";
import { type Actor, auditRecord } from "../admin-audit";
import { librarianOf } from "../agent/runtime";
import { SESSION_CHECK_MS } from "../auth";
import { STAGE_LEASE_MS } from "../library";
import { now } from "../util";
import type { Bound } from "./database";
import { storeOf } from "./door";
import { PLACE, tablesOf } from "./places";
import { addRows, NO_ROWS, type Sum } from "./sums";

export type MoveMessage = { stage: "move"; userId: string };

export type { MoveFailure };
/** Why a move ended without the library in its store. */
export { MOVE_FAILURES };

type State = "asked" | "waiting" | "copying" | "checking" | "leaving" | "done" | "failed";

interface Move {
  user_id: string;
  state: State;
  table_at: number;
  row_at: number;
  counts: string;
  sums: string;
  rows: number;
  tries: number;
  restarts: number;
  began_at: number | null;
  turned_at: number | null;
}

/** How long one delivery works before it sends the next. */
export const STEP_MS = 20_000;
/**
 * What one delivery asks of the database and the store before it sends the next, whatever the
 * time: a Worker's invocation has a limit on both, and a step that met it would begin again
 * where it began.
 */
export const STEP_CALLS = 400;
let stepCalls = STEP_CALLS;
/** For a test: a step that asks this little, so that a small table needs several. */
export function useStepCalls(calls: number = STEP_CALLS): void {
  stepCalls = calls;
}
/** A page of the database is three statements (the columns, the sizes, the rows), and the end
 * of a table two. */
const pageCalls = (page: Page | null) => (page === null ? 2 : 3);
/** A step that died holds the move for this long. */
const LEASE_MS = 5 * 60_000;
/**
 * Work that began before the library closed is waited for, and no longer than a stage's lease:
 * that is longer than an invocation of the queue or of the schedule lives (15 minutes), so
 * whatever still says it is running then has no writer behind it.
 */
const WAIT_MS = STAGE_LEASE_MS;
/**
 * An instance of the Worker trusts a session, and with it what the account's flag said, for
 * `SESSION_CHECK_MS`; a request it then answers may go on working for half a minute after its
 * answer (`waitUntil`). So this long after the flag changed, no request acts on the old one.
 */
export const SETTLE_MS = SESSION_CHECK_MS + 30_000;
const WAIT_SECONDS = 20;
/** Steps that may fail one after another, and copies that may be begun again. */
export const MOVE_TRIES = 5;
export const MOVE_RESTARTS = 2;
/** Rows whose sizes are looked at for one page, and the text of one page, about. */
const LOOK_AT = 500;
const PAGE_BYTES = 1_000_000;
/** Rows one statement of a store's batch writes are one: a row's values are its arguments. */
const ROWS_A_CALL = 50;
/** Rows one statement deletes from the database once the library has moved. */
const LEAVE_ROWS = 500;

/**
 * The library's tables in the order they are filled: an account's removal deletes a table before
 * every table it points to, so the other way round fills each after what it points to. A table
 * removal does not name goes last.
 */
export function moveOrder(): string[] {
  const ordered = [...MEMBER_TABLES].reverse().filter((table) => PLACE[table] === "store");
  const rest = tablesOf("store").filter((table) => !ordered.includes(table as never));
  return [...ordered, ...rest];
}

type MoveEnv = Pick<Env, "DB" | "MEMBER_STORE" | "LIBRARIAN" | "ENVIRONMENT" | "INGEST">;

/**
 * Asks for a member's library to be moved. False when it is in its store already, on its way, or
 * the account is not one that can be moved. A move that failed before is asked for anew.
 *
 * Asked by an admin (`by`, decision 1164), the audit log gets its record in the batch of the
 * asking, and only when the asking takes: with the account's id, and how its last move ended.
 */
export async function askMove(
  env: MoveEnv,
  userId: string,
  at = now(),
  by?: Actor,
): Promise<boolean> {
  const ask = env.DB.prepare(
    `INSERT INTO store_moves (user_id, state, asked_at, touched_at)
     SELECT id, 'asked', ?2, ?2 FROM users WHERE id = ?1 AND store = 'shared' AND removal_at IS NULL
     ON CONFLICT (user_id) DO UPDATE SET state = 'asked', table_at = 0, row_at = 0, counts = '{}',
       sums = '', rows = 0, tries = 0, restarts = 0, lease_until = 0, asked_at = ?2, began_at = NULL,
       touched_at = ?2, turned_at = NULL, ended_at = NULL, reason = NULL
     WHERE store_moves.ended_at IS NOT NULL`,
  ).bind(userId, at);
  let asked: D1Result;
  if (by) {
    // The record goes ahead of the asking and reads what was there itself (decision 1030). Its
    // condition is the asking's own: a library of the database's, an account that stays, and no
    // move under way.
    const record = auditRecord(
      env.DB,
      by,
      "store.move",
      userId,
      {
        beforeSql: {
          sql: `(SELECT json_object('store', u.store, 'move',
                   (SELECT m.state FROM store_moves m WHERE m.user_id = u.id))
                 FROM users u WHERE u.id = ?)`,
          binds: [userId],
        },
        after: { move: "asked" },
      },
      at,
      {
        sql: `EXISTS (SELECT 1 FROM users u WHERE u.id = ? AND u.store = 'shared'
                AND u.removal_at IS NULL)
              AND NOT EXISTS (SELECT 1 FROM store_moves m WHERE m.user_id = ?
                AND m.ended_at IS NULL)`,
        binds: [userId, userId],
      },
    );
    asked = (await env.DB.batch([record, ask]))[1] as D1Result;
  } else asked = await ask.run();
  if (!asked.meta.changes) return false;
  await env.INGEST.send({ stage: "move", userId } satisfies MoveMessage);
  return true;
}

/**
 * The schedule's step `moves`: sends the message of a move that was asked for by a row alone, or
 * that has not got anywhere for a while (its message was lost, or its step died). Safe to run
 * twice: a step that is at work holds the move, and a second message finds it held.
 */
export async function sendMoves(
  env: MoveEnv,
  at = now(),
): Promise<{ sent: number; moving: number; freed: number }> {
  const { results } = await env.DB.prepare(
    `SELECT user_id, state, touched_at FROM store_moves WHERE ended_at IS NULL
     ORDER BY touched_at LIMIT 100`,
  ).all<{ user_id: string; state: State; touched_at: number }>();
  let sent = 0;
  for (const move of results) {
    if (move.touched_at > at - 2 * LEASE_MS) continue;
    await env.INGEST.send({ stage: "move", userId: move.user_id } satisfies MoveMessage);
    sent++;
  }
  // An account that says `moving` and has no move under way would stay closed for good (a row
  // that was written by hand, a register put back from a backup): its library is the
  // database's, so the store is emptied and the account says so again. Unless the store says
  // the library lives in it: then the register is what is wrong, the account stays closed so
  // that the two places do not drift apart, and its move is noted as failed for that reason,
  // which the portal names. One that is noted so is not looked at again.
  const { results: stranded } = await env.DB.prepare(
    `SELECT u.id FROM users u INDEXED BY users_moving
     WHERE u.store = 'moving' AND NOT EXISTS
       (SELECT 1 FROM store_moves m WHERE m.user_id = u.id
          AND (m.ended_at IS NULL OR m.reason = 'holds'))
     LIMIT 20`,
  ).all<{ id: string }>();
  let freed = 0;
  for (const { id } of stranded) {
    const store = storeOf(env, id);
    if (await store.holds(id)) {
      await env.DB.prepare(
        `INSERT INTO store_moves (user_id, state, asked_at, touched_at, ended_at, reason)
         VALUES (?1, 'failed', ?2, ?2, ?2, 'holds')
         ON CONFLICT (user_id) DO UPDATE SET state = 'failed', reason = 'holds', ended_at = ?2
         WHERE store_moves.ended_at IS NOT NULL`,
      )
        .bind(id, at)
        .run();
      continue;
    }
    if (!(await store.clear(id))) continue;
    const back = await env.DB.prepare(
      `UPDATE users SET store = 'shared' WHERE id = ?1 AND store = 'moving' AND NOT EXISTS
         (SELECT 1 FROM store_moves m WHERE m.user_id = ?1 AND m.ended_at IS NULL)`,
    )
      .bind(id)
      .run();
    freed += back.meta.changes;
  }
  return { sent, moving: results.length, freed };
}

/** What a step asks of the queue next: nothing more, or itself again after a wait. */
type Next = { again: number } | { ended: State };

/**
 * One delivery of a move's message. It never throws for what the move itself can answer: a step
 * that failed is counted, and after `MOVE_TRIES` the library is the database's again.
 */
export async function moveStep(env: MoveEnv, userId: string, at = now()): Promise<Next> {
  // One step at a time: a second message, sent by the schedule or delivered twice, finds it held.
  const taken = await env.DB.prepare(
    `UPDATE store_moves SET lease_until = ?2 WHERE user_id = ?1 AND ended_at IS NULL
       AND lease_until <= ?3 RETURNING *`,
  )
    .bind(userId, at + LEASE_MS, at)
    .first<Move>();
  if (!taken) {
    const state = await env.DB.prepare("SELECT state, ended_at FROM store_moves WHERE user_id = ?")
      .bind(userId)
      .first<{ state: State; ended_at: number | null }>();
    // No move, or one that ended: nothing is sent again. One that is held is gone on with by
    // its holder, or by the schedule when the holder died.
    return { ended: state?.state ?? "failed" };
  }
  let next: Next;
  try {
    next = await part(env, taken, at);
    if ("again" in next)
      await env.DB.prepare(
        "UPDATE store_moves SET lease_until = 0, tries = 0, touched_at = ?2 WHERE user_id = ?1",
      )
        .bind(userId, now())
        .run();
  } catch (error) {
    // The error's words may be a statement's, with a row's values: only that it failed is kept.
    console.error("A step of a library's move failed", error instanceof Error ? error.name : "");
    if (taken.tries + 1 >= MOVE_TRIES) {
      const given = await fail(env, userId, "tries");
      if (given) return given;
    }
    // Counted, and tried again: also after the flag turned, when giving up is no longer a way
    // out and the rows that are left here wait for a step that gets through. Its message is on
    // its way (below), so the schedule is told that the move is looked after: it would otherwise
    // send one more at each of its steps, and each would go on for good.
    await env.DB.prepare(
      "UPDATE store_moves SET lease_until = 0, tries = MIN(tries + 1, ?2), touched_at = ?3 WHERE user_id = ?1",
    )
      .bind(userId, MOVE_TRIES, now())
      .run();
    next = { again: 30 * Math.min(taken.tries + 1, 2 * MOVE_TRIES) };
  }
  if ("again" in next)
    await env.INGEST.send({ stage: "move", userId } satisfies MoveMessage, {
      delaySeconds: next.again,
    });
  return next;
}

/**
 * The library is the database's again, and the store is emptied of the copy. Null, and nothing
 * done, once the flag has turned: the library then lives in its store, the store refuses to be
 * emptied, and the move can only go on.
 */
async function fail(env: MoveEnv, userId: string, reason: MoveFailure): Promise<Next | null> {
  const flag = await env.DB.prepare("SELECT store FROM users WHERE id = ?")
    .bind(userId)
    .first<string>("store");
  if (flag === "own") {
    // A move that had not turned it has nothing to give back either: it ends as it is.
    const ended = await env.DB.prepare(
      `UPDATE store_moves SET state = 'failed', reason = ?2, ended_at = ?3, lease_until = 0
       WHERE user_id = ?1 AND ended_at IS NULL AND state <> 'leaving'`,
    )
      .bind(userId, reason, now())
      .run();
    return ended.meta.changes ? { ended: "failed" } : null;
  }
  // The store first: once the flag says `shared`, a store that still held rows would be a second
  // copy that nothing deletes from.
  const store = storeOf(env, userId);
  if (!(await store.clear(userId)) && (await store.holds(userId))) return held(env, userId);
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET store = 'shared' WHERE id = ? AND store = 'moving'").bind(
      userId,
    ),
    env.DB.prepare(
      `UPDATE store_moves SET state = 'failed', reason = ?2, ended_at = ?3, lease_until = 0
       WHERE user_id = ?1`,
    ).bind(userId, reason, now()),
  ]);
  return { ended: "failed" };
}

/**
 * The store says the library lives in it, and the register says otherwise: the move ends here.
 * Neither copy is changed and the account says what it said, so one that was closed stays closed.
 * What puts the register in step with the stores is the keeper's run `register` (docs/backups.md).
 */
async function held(env: MoveEnv, userId: string): Promise<Next> {
  await env.DB.prepare(
    `UPDATE store_moves SET state = 'failed', reason = 'holds', ended_at = ?2, lease_until = 0
     WHERE user_id = ?1 AND ended_at IS NULL`,
  )
    .bind(userId, now())
    .run();
  return { ended: "failed" };
}

const save = (env: MoveEnv, userId: string, set: string, ...values: (string | number)[]) =>
  env.DB.prepare(`UPDATE store_moves SET ${set} WHERE user_id = ?1`)
    .bind(userId, ...values)
    .run();

/** The table being compared: which place is being read, and the sums of the rows read so far. */
interface Under {
  side: "here" | "there";
  here: Sum;
  there: Sum;
}
const BEGUN: Under = { side: "here", here: NO_ROWS, there: NO_ROWS };

async function part(env: MoveEnv, move: Move, at: number): Promise<Next> {
  const userId = move.user_id;
  const account = await env.DB.prepare("SELECT store, removal_at FROM users WHERE id = ?")
    .bind(userId)
    .first<{ store: string; removal_at: number | null }>();
  // An account that is gone, or whose time to undo its deletion has passed, is not moved: the
  // removal takes its rows where they are.
  const until = Date.now() + STEP_MS;
  let calls = 0;
  const over = () => Date.now() >= until || calls >= stepCalls;
  const spend = (asked: number) => {
    calls += asked;
  };
  // After the turn the library lives in its store whatever became of the account since: what
  // is left of it here is deleted.
  if (move.state === "leaving") {
    const from = (move.turned_at ?? at) + SETTLE_MS;
    if (at < from) return { again: Math.ceil((from - at) / 1000) };
    return leave(env, userId, move.table_at, at, over, spend);
  }
  const gone =
    !account ||
    account.store === "own" ||
    (account.removal_at !== null && account.removal_at <= at);
  if (gone) return (await fail(env, userId, "account")) ?? { ended: "done" };
  const store = storeOf(env, userId);
  // Asked in every step, before anything is written to the store: the register can be put back
  // between two steps as well.
  if (await store.holds(userId)) return held(env, userId);
  let state = move.state;

  if (state === "asked") {
    await env.DB.prepare("UPDATE users SET store = 'moving' WHERE id = ? AND store = 'shared'")
      .bind(userId)
      .run();
    if (!(await store.clear(userId))) throw new Error("the store was not emptied");
    await save(env, userId, "state = 'waiting', began_at = ?2", at);
    return { again: SETTLE_MS / 1000 };
  }

  if (state === "waiting") {
    const began = move.began_at ?? at;
    if (at < began + SETTLE_MS) return { again: WAIT_SECONDS };
    if (at < began + WAIT_MS) {
      // A stage that took its job before the library closed still holds the database open, and
      // so does a run of the Librarian's. Both end by themselves.
      const busy = await env.DB.prepare(
        "SELECT 1 AS busy FROM jobs WHERE user_id = ? AND status = 'running' AND updated_at > ? LIMIT 1",
      )
        .bind(userId, at - STAGE_LEASE_MS)
        .first<{ busy: number }>();
      const settled = await librarianOf(env, userId, "shared").quiet(userId);
      // And so does a step of the schedule that chose its accounts before the library closed:
      // it works through them with the database open, and a job's row does not show it.
      const step = await env.DB.prepare(
        `SELECT 1 AS busy FROM job_runs WHERE status = 'running' AND started_at <= ?1
           AND started_at > ?2 LIMIT 1`,
      )
        .bind(began + SETTLE_MS, at - STAGE_LEASE_MS)
        .first<{ busy: number }>();
      if (busy || step || !settled) return { again: WAIT_SECONDS };
    }
    await save(env, userId, "state = 'copying', table_at = 0, row_at = 0, rows = 0");
    state = "copying";
    move = { ...move, table_at: 0, row_at: 0, rows: 0 };
  }

  const tables = moveOrder();

  if (state === "copying") {
    let { table_at: tableAt, row_at: rowAt, rows } = move;
    while (tableAt < tables.length) {
      const table = tables[tableAt] as string;
      const page = await nextPage(env.DB, table, userId, rowAt);
      calls += pageCalls(page) + 1;
      if (page === null) {
        tableAt++;
        rowAt = 0;
      } else {
        calls += await give(store, userId, table, page);
        rowAt = page.last;
        rows += page.rows.length;
      }
      await save(env, userId, "table_at = ?2, row_at = ?3, rows = ?4", tableAt, rowAt, rows);
      if (over() && tableAt < tables.length) return { again: 0 };
    }
    await save(
      env,
      userId,
      "state = 'checking', table_at = 0, row_at = 0, counts = '{}', sums = ''",
    );
    // The comparison is a step of its own, with a step's whole time.
    return { again: 0 };
  }

  // Checking: a table at a time, read again in both places, first here and then there. A table
  // that one step does not get through is gone on with from the row it reached.
  const counts = JSON.parse(move.counts) as Record<string, number>;
  let under: Under = move.sums ? (JSON.parse(move.sums) as Under) : BEGUN;
  let rowAt = move.row_at;
  const later = async (): Promise<Next> => {
    await save(env, userId, "row_at = ?2, sums = ?3", rowAt, JSON.stringify(under));
    return { again: 0 };
  };
  for (let tableAt = move.table_at; tableAt < tables.length; tableAt++) {
    const table = tables[tableAt] as string;
    while (under.side === "here") {
      const page = await nextPage(env.DB, table, userId, rowAt);
      calls += pageCalls(page);
      if (page === null) {
        under = { ...under, side: "there" };
        rowAt = 0;
      } else {
        under = { ...under, here: addRows(under.here, page.rows) };
        rowAt = page.last;
      }
      if (over()) return later();
    }
    for (;;) {
      const answer = await store.sum(userId, table, rowAt, under.there);
      calls++;
      if (answer === null) throw new Error("the store did not answer for a table");
      under = { ...under, there: answer.sum };
      if (answer.last === null) break;
      rowAt = answer.last;
      if (over()) return later();
    }
    const { here, there } = under;
    if (here.count !== there.count || here.sum !== there.sum) return again(env, move, at);
    counts[table] = here.count;
    under = BEGUN;
    rowAt = 0;
    await save(
      env,
      userId,
      "table_at = ?2, row_at = 0, sums = '', counts = ?3",
      tableAt + 1,
      JSON.stringify(counts),
    );
    calls++;
    if (over() && tableAt + 1 < tables.length) return { again: 0 };
  }

  return turn(env, move, tables, counts, at);
}

/** The two places differed: the copy is begun again, a few times. */
async function again(env: MoveEnv, move: Move, at: number): Promise<Next> {
  if (move.restarts >= MOVE_RESTARTS)
    return (await fail(env, move.user_id, "differs")) ?? { ended: "done" };
  if (!(await storeOf(env, move.user_id).clear(move.user_id)))
    throw new Error("the store was not emptied");
  // It waits again first, as long as a move just asked for: what differed was written by work
  // that had not ended.
  await save(
    env,
    move.user_id,
    "state = 'waiting', began_at = ?2, restarts = restarts + 1, table_at = 0, row_at = 0, counts = '{}', sums = ''",
    at,
  );
  return { again: SETTLE_MS / 1000 };
}

/**
 * Turns the flag, in one batch of the database. The statement that turns it holds each table to
 * the count that was compared, and every other statement of the batch does its work only once
 * the flag says `own`: so either the library is in its store, or nothing changed. The member's
 * rows here then leave (`leave`), in the steps after this one.
 */
async function turn(
  env: MoveEnv,
  move: Move,
  tables: string[],
  counts: Record<string, number>,
  at: number,
): Promise<Next> {
  const userId = move.user_id;
  const same = tables
    .map((table) => `(SELECT COUNT(*) FROM ${table} WHERE user_id = ?1) = ${Number(counts[table])}`)
    .join(" AND ");
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE users SET store = 'own' WHERE id = ?1 AND store = 'moving' AND ${same}`,
    ).bind(userId),
    // The portal finds a page shared with the admin by its mark (decision 1153).
    env.DB.prepare(
      `INSERT OR REPLACE INTO report_marks (id, user_id, expires_at)
       SELECT id, user_id, expires_at FROM reports
       WHERE user_id = ?1 AND ended_at IS NULL AND expires_at > ?2 AND ${MOVED}`,
    ).bind(userId, at),
    env.DB.prepare(
      `UPDATE store_moves SET state = 'leaving', table_at = 0, row_at = 0, sums = '',
         turned_at = ?2 WHERE user_id = ?1 AND ${MOVED}`,
    ).bind(userId, at),
  ]);
  const flag = await env.DB.prepare("SELECT store FROM users WHERE id = ?")
    .bind(userId)
    .first<string>("store");
  // A row came or went after its table was compared.
  if (flag !== "own") return again(env, move, at);
  // The store notes for itself that the library lives in it (`holds`, decision 1159), which the
  // keeper asks when the register is lost. Asked again, and waited for, when the rows have left.
  await storeOf(env, userId)
    .begin(userId)
    .catch(() => {});
  // An instance of the Worker that still knows the account as `moving` reads the library here
  // for as long as it trusts a session: the rows stay whole until then, and leave afterwards.
  return { again: SETTLE_MS / 1000 };
}

const MOVED = "EXISTS (SELECT 1 FROM users WHERE id = ?1 AND store = 'own')";

/**
 * The member's rows leave the database, now that the library is in its store and nothing reads
 * them here: a table at a time and some rows at a time, since a library of any size deleted in
 * one transaction would meet the database's limits and never move. Deleted as an account's
 * removal deletes, a table before every table it points to. A step that stops goes on with the
 * table it reached, and what it deleted stays deleted. Each statement works only while the
 * flag says `own`.
 */
async function leave(
  env: MoveEnv,
  userId: string,
  from: number,
  at: number,
  over: () => boolean,
  spend: (calls: number) => void,
): Promise<Next> {
  // No row leaves before the store has noted that the library lives in it (`holds`, decision
  // 1159): from here on the store is the only place that has it, and the only one that could
  // say so if the register were lost. A store that does not answer is a failed step, tried again.
  if (!(await storeOf(env, userId).begin(userId)))
    throw new Error("the store did not note its library");
  spend(1);
  const leaving = [...moveOrder()].reverse();
  for (let tableAt = from; tableAt < leaving.length; tableAt++) {
    const table = leaving[tableAt] as string;
    for (;;) {
      const gone = await env.DB.prepare(
        `DELETE FROM ${table} WHERE rowid IN
           (SELECT rowid FROM ${table} WHERE user_id = ?1 LIMIT ${LEAVE_ROWS}) AND ${MOVED}`,
      )
        .bind(userId)
        .run();
      spend(1);
      if (gone.meta.changes < LEAVE_ROWS) break;
      if (over()) {
        await save(env, userId, "table_at = ?2", tableAt);
        return { again: 0 };
      }
    }
    if (over() && tableAt + 1 < leaving.length) {
      await save(env, userId, "table_at = ?2", tableAt + 1);
      return { again: 0 };
    }
  }
  // The Librarian that worked on the database is ended: the member's is now the one beside the
  // store (decision 1006).
  await librarianOf(env, userId, "shared").moved(userId);
  // The store looks at its scheduled work, and tells the statistics, from now on: only now,
  // when the database no longer counts the rows. Both are asked before the move is marked done:
  // one that fails is a failed step, tried again, since nothing looks at a move that has ended
  // and a store nobody woke would do none of its member's work until they next came.
  if (!(await storeOf(env, userId).begin(userId))) throw new Error("the store did not begin");
  await env.DB.prepare(
    `UPDATE store_moves SET state = 'done', ended_at = ?2, lease_until = 0
     WHERE user_id = ?1 AND state = 'leaving'`,
  )
    .bind(userId, at)
    .run();
  return { ended: "done" };
}

interface Page {
  rows: Record<string, unknown>[];
  /** Each row's number in its table. */
  numbers: number[];
  last: number;
}

/** The member's next rows of a table after the row numbered `after`: about a megabyte of them. */
async function nextPage(
  db: D1Database,
  table: string,
  userId: string,
  after: number,
): Promise<Page | null> {
  const { results: columns } = await db
    .prepare("SELECT name FROM pragma_table_info(?)")
    .bind(table)
    .all<{ name: string }>();
  const size = columns
    .map((column) => `COALESCE(LENGTH(CAST("${column.name}" AS BLOB)), 4)`)
    .join(" + ");
  const { results: sizes } = await db
    .prepare(
      `SELECT rowid AS r, ${size} AS n FROM ${table}
       WHERE user_id = ?1 AND rowid > ?2 ORDER BY rowid LIMIT ${LOOK_AT}`,
    )
    .bind(userId, after)
    .all<{ r: number; n: number }>();
  if (!sizes.length) return null;
  let bytes = 0;
  let count = 0;
  for (const row of sizes) {
    if (count && bytes + row.n > PAGE_BYTES) break;
    bytes += row.n;
    count++;
  }
  const last = (sizes[count - 1] as { r: number }).r;
  const { results } = await db
    .prepare(
      `SELECT * FROM ${table} WHERE user_id = ?1 AND rowid > ?2 AND rowid <= ?3 ORDER BY rowid`,
    )
    .bind(userId, after, last)
    .all<Record<string, unknown>>();
  return { rows: results, numbers: sizes.slice(0, count).map((row) => row.r), last };
}

/**
 * Writes rows into the member's store, and answers how many times it asked the store. Each row
 * is written under the number it has in the database, so a row that is there already is written
 * over, also in a table with no key of its own (the search index): a page that is copied twice,
 * after a step that died before it noted how far it got, is there once.
 */
async function give(
  store: ReturnType<typeof storeOf>,
  userId: string,
  table: string,
  { rows, numbers }: Page,
): Promise<number> {
  let asks = 0;
  for (let from = 0; from < rows.length; from += ROWS_A_CALL) {
    const asked = rows.slice(from, from + ROWS_A_CALL).map((row, at) => {
      const columns = Object.keys(row);
      return {
        sql: `INSERT OR REPLACE INTO ${table} (rowid, ${columns.join(", ")}) VALUES (?, ${columns.map(() => "?").join(", ")})`,
        values: [
          numbers[from + at] as number,
          // D1 reads a blob as an array of numbers.
          ...columns.map((column) => {
            const value = row[column];
            return (Array.isArray(value) ? new Uint8Array(value).buffer : value) as Bound;
          }),
        ],
      };
    });
    const answer: { failed?: string } = await store.statements(userId, asked);
    asks++;
    if (answer.failed !== undefined) throw new Error("the store did not take a table's rows");
  }
  return asks;
}
