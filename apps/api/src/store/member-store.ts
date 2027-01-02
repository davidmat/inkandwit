import { DurableObject } from "cloudflare:workers";
import type { JobName } from "@library/schema";
import { logEvent } from "@library/schema/logs";
import { memberSchedule } from "../agent/schedule";
import { SETTLE_MS } from "../encyclopedia/pending";
import { type GroupTold, tellGroup } from "../groups";
import { removeAllPassages } from "../passages";
import { storeMeasures, type Told, tellStatistics, untellStatistics } from "../statistics";
import { deleteVectors, VECTOR_KINDS } from "../vectors";
import { type Bound, storeDatabase } from "./database";
import { PLACE } from "./places";
import { StoreBehind, schemaOf, standInFor, upToDate } from "./schema";
import { addRows, type Sum } from "./sums";
import { memberUpkeep, TICK_MS } from "./upkeep";

/** The longest a store waits between looks that fail, before it stops looking by itself. */
const GIVE_UP_MS = 24 * 3600_000;
/** The longest a store waits to look again while its library's rows still leave the database. */
const LEAVING_MS = 3600_000;

/** What a member reads while their store cannot bring its tables up to date. */
export const STORE_BEHIND =
  "Your library cannot be opened just now. Nothing in it is lost, and it is tried again by itself.";

/**
 * Says in the log that a part of a store's own work failed, so that the keeper can count it: an
 * error caught under an alarm is otherwise seen by nobody (#815). `part` is a name of the
 * program's own, and so is a migration's file; whose store it is, is not said.
 */
export function storeFailed(part: string, error: unknown, migration?: string): void {
  console.error("A store's own work failed", part, error);
  logEvent({
    message: `A store's own work failed (${part})`,
    "event.name": "store.failed",
    part,
    ...(migration ? { migration } : {}),
  });
}

/** The header in which the door names the member a request is for. Only the door writes it. */
export const MEMBER_HEADER = "Library-Member";

/** What answers a library's request inside a store: the API's own routes, given by `index.ts`. */
type LibraryApp = (
  request: Request,
  env: Env,
  ctx: ExecutionContext,
) => Response | Promise<Response>;
let library: LibraryApp | null = null;

/** The API's routes, for a store to answer with. Set once, where the routes are made. */
export function serveLibraryWith(app: LibraryApp): void {
  library = app;
}

let standIns: (() => Partial<Env>) | null = null;

/**
 * Lets a test give every store the stand-ins its Worker runs on (a model, the vectors, the
 * queue). A store's bindings are its own, so a test cannot replace them from outside as it does
 * the Worker's, and the real ones cannot be reached where tests run.
 */
export function useStoreBindings(bindings: (() => Partial<Env>) | null): void {
  standIns = bindings;
}

/**
 * One member's library, in a Durable Object of its own (decisions 998 and 1005, #555).
 *
 * Its SQLite holds the tables the database has, kept up to date by the store itself
 * (`schema.ts`). A request reaches it only through the door (`door.ts`), which names the member
 * from the session; the store then answers with the API's own routes, given its SQLite where they
 * expect the database. A statement there that reaches a table of the register is refused
 * (`storeDatabase`'s `only`), so a route answers from a store only once it reads nothing else.
 *
 * A new member's library lives here from the start (decision 1165), and one that began in the
 * database comes here by the mover (`moves.ts`): `users.store` in the register says which.
 */
/** Where a store that is being emptied notes how far it got with its library's vectors. */
const FORGETTING = "forgetting";
/** Rows whose vectors go in one call to the index, and calls to it in one call to `forget`. */
const FORGET_ROWS = 100;
const FORGET_CALLS = 100;

/** Where a store notes what it told the statistics, in its own storage. */
const TOLD = "told";
/** What the store told of its member's group (`groups.ts`). */
const GROUP_TOLD = "group-told";
/** Kept once the register said the library lives here. */
const HOLDS = "holds";
/** Rows of a table summed in one call for the mover. */
const SUM_ROWS = 200;
const SUM_PAGES = 5;

/** A store that gave up looking: it sleeps until its member or new material comes. */
const fellAsleep = () =>
  logEvent({
    message: "A store stopped looking at its scheduled work",
    "event.name": "store.asleep",
  });

export class MemberStore extends DurableObject<Env> {
  private awake = false;

  /**
   * Brings the tables up to date, once in this object's life, before anything is answered from
   * them. An object runs one call at a time until it waits, and this does not wait, so no other
   * call sees the tables half made. It is not done when the object is made: emptying the store
   * of an account that never had a library there must not first fill it.
   */
  private wake(): void {
    if (this.awake) return;
    upToDate(this.ctx.storage);
    this.awake = true;
  }

  /**
   * The same where a refusal is an answer and no error: false when the store holds rows that a
   * migration does not fit. It is then as it was before, and says so in the log with the
   * migration's file name.
   */
  private wakes(): boolean {
    try {
      this.wake();
      return true;
    } catch (error) {
      if (!(error instanceof StoreBehind)) throw error;
      storeFailed("schema", error.cause, error.migration);
      return false;
    }
  }

  /**
   * Whose store this is. A store is found by its member's id, so its name says it; the first
   * member it was opened for is kept as well, for a runtime that does not tell an object its name.
   */
  private async isOf(member: string): Promise<boolean> {
    const name = this.ctx.id.name;
    const kept = await this.ctx.storage.get<string>("member");
    if (name !== undefined ? name !== member : kept !== undefined && kept !== member) return false;
    // Kept as well where the name says it: an alarm is not told its object's name.
    if (kept === undefined) await this.ctx.storage.put("member", member);
    return true;
  }

  /** Whether a statement asked of this store since it was last looked at marked new material, or left a comment to answer. */
  private marked = false;

  /** The store's SQLite as the library's code expects a database, which says when one marks. */
  private database(register?: D1Database): D1Database {
    return storeDatabase(this.ctx.storage, {
      only: "store",
      ...(register ? { register } : {}),
      heard: (sql) => {
        if (/^\s*INSERT INTO (?:encyclopedia_pending|page_comments)\b/i.test(sql))
          this.marked = true;
      },
    });
  }

  /**
   * Sets the alarm, unless one is set for sooner: the store then looks at its own scheduled work
   * (`memberSchedule`) once what was marked has settled. Two things wake a store that sleeps:
   * new material marked for the Encyclopedia or a comment on a page, by whoever made it, and the member's own
   * request. Nothing else does, so a member who is away wakes no store (decision 990).
   */
  private async arm(): Promise<void> {
    this.marked = false;
    // An alarm further off was set by a look that failed or found nothing new, or is for
    // something that waits (a card that fades next week): the member is here now, or there is
    // new material, so the look comes sooner.
    const soon = Date.now() + SETTLE_MS;
    const set = await this.ctx.storage.getAlarm();
    if (set === null || set > soon) await this.ctx.storage.setAlarm(soon);
  }

  /** The bindings the library's code runs on in this store, for its member. */
  private memberEnv(member: string): Env {
    const given = standIns?.() ?? {};
    // The register is the Worker's database, or the one a test gave in its place.
    const register = given.DB ?? this.env.DB;
    return {
      ...this.env,
      ...given,
      DB: this.database(register),
      REGISTER: register,
      MEMBER: member,
    };
  }

  /**
   * When to look again after a look that failed: at the schedule's next step, then twice as
   * long each time, and after a wait of a day not at all. A look that keeps failing (the
   * register away, a statement that breaks) cannot say whether its member is here, so it must
   * not keep the store of a member who is away awake for good (decision 990): the member's
   * next request or the next mark sets the alarm again.
   */
  private async afterFailure(at: number): Promise<number | null> {
    const failed = (await this.ctx.storage.get<number>("failed")) ?? 0;
    const wait = TICK_MS * 2 ** failed;
    if (wait > GIVE_UP_MS) {
      await this.ctx.storage.delete("failed");
      return null;
    }
    await this.ctx.storage.put("failed", failed + 1);
    return at + wait;
  }

  /**
   * When to look again while material of a member who is away is not taken in: at the
   * schedule's next step after the run was first asked for, then twice as long for each look
   * that finds the same marks still waiting, and after a wait of a day not at all. A run that
   * keeps failing (a model that is off, an account that rests) then keeps no store awake; a new
   * mark is another time and begins again, and the member's return is a reason of its own.
   */
  private async whileStuck(at: number, mark: number): Promise<number | null> {
    const kept = await this.ctx.storage.get<{ mark: number; looks: number }>("stuck");
    const looks = kept?.mark === mark ? kept.looks + 1 : 0;
    await this.ctx.storage.put("stuck", { mark, looks });
    const wait = TICK_MS * 2 ** looks;
    return wait > GIVE_UP_MS ? null : at + wait;
  }

  /**
   * The store's own scheduled work (#557): what the schedule's steps do for the accounts they
   * choose from the shared database, done for this store's member. It sets its next alarm
   * itself, or none.
   */
  async alarm(): Promise<void> {
    const member = this.ctx.id.name ?? (await this.ctx.storage.get<string>("member"));
    if (member === undefined) return;
    // A store looks at scheduled work, and tells the statistics, only for a library that lives
    // in it. One that is being filled by the mover (#560) is the database's still, and is
    // counted there: its first look is the one the mover asks for when the rows have left
    // (`begin`). A store that sleeps on this is woken by that, or by its member.
    const at = Date.now();
    let next: number | null;
    try {
      if (!(await this.lives(member, true))) {
        // Woken while its move was ending (the mover wakes it just before it marks the move
        // done): it looks again shortly, or it would sleep until its member next came.
        // Soon at first and then less often: a move whose last steps keep failing must not wake
        // its store every minute for days (#816).
        if (await this.lives(member)) {
          const looks = (await this.ctx.storage.get<number>("leaving")) ?? 0;
          await this.ctx.storage.put("leaving", looks + 1);
          await this.ctx.storage.setAlarm(at + Math.min(60_000 * 2 ** looks, LEAVING_MS));
        }
        return;
      }
      await this.ctx.storage.delete("leaving");
    } catch (error) {
      // The register did not answer: the look is tried again as one that failed is.
      storeFailed("register", error);
      next = await this.afterFailure(at);
      if (next !== null) await this.ctx.storage.setAlarm(next);
      else fellAsleep();
      return;
    }
    if (!this.wakes()) {
      // Only other code mends this, and nobody has to come for it: the store goes on looking,
      // once a day at the least.
      await this.ctx.storage.setAlarm((await this.afterFailure(at)) ?? at + GIVE_UP_MS);
      return;
    }
    standInFor(this.ctx.storage, member);
    const env = this.memberEnv(member);
    // Each by itself: a schedule that failed keeps no feed unread and nothing past its period.
    let failed = false;
    let runs: number | null = null;
    let upkeep: number | null = null;
    try {
      const look = await memberSchedule(env, member, at);
      runs = look.stuck === null ? look.next : await this.whileStuck(at, look.stuck);
      if (look.stuck === null) await this.ctx.storage.delete("stuck");
    } catch (error) {
      storeFailed("schedule", error);
      failed = true;
    }
    try {
      upkeep = await memberUpkeep(env, member, at, undefined, storeFailed);
    } catch (error) {
      storeFailed("housekeeping", error);
      failed = true;
    }
    const again = failed ? await this.afterFailure(at) : null;
    if (!failed) await this.ctx.storage.delete("failed");
    const times = [runs, upkeep, again].filter((time): time is number => time !== null);
    next = times.length ? Math.min(...times) : null;
    if (failed && next === null) fellAsleep();
    await this.tell(member, at);
    this.marked = false;
    // A request or a mark that came while this ran set an alarm of its own: the sooner one holds.
    const meanwhile = await this.ctx.storage.getAlarm();
    if (next !== null && (meanwhile === null || next < meanwhile))
      await this.ctx.storage.setAlarm(next);
  }

  /**
   * Tells the register what this library adds to the statistics (decision 1152): the register is
   * written first and the note of what was told after it, since a figure told and not noted is
   * told again as a difference of nothing only once the note is kept. A failure here costs the
   * schedule nothing: the next look tells the same difference.
   */
  private async tell(member: string, at: number): Promise<void> {
    try {
      const told = await this.ctx.storage.get<Told>(TOLD);
      const next = await tellStatistics(
        this.memberEnv(member).DB,
        member,
        told,
        at,
        storeMeasures(this.ctx.storage.sql.databaseSize),
      );
      await this.ctx.storage.put(TOLD, next);
    } catch (error) {
      storeFailed("statistics", error);
    }
    try {
      const told = await this.ctx.storage.get<GroupTold>(GROUP_TOLD);
      await this.ctx.storage.put(
        GROUP_TOLD,
        await tellGroup(this.memberEnv(member).DB, member, told, at),
      );
    } catch (error) {
      storeFailed("groups", error);
    }
  }

  async fetch(request: Request): Promise<Response> {
    const member = request.headers.get(MEMBER_HEADER);
    if (!member || !(await this.isOf(member)))
      return Response.json({ error: "not this member's store" }, { status: 403 });
    if (!this.wakes()) {
      await this.arm();
      return Response.json(
        { error: STORE_BEHIND },
        { status: 503, headers: { "Retry-After": "3600" } },
      );
    }
    standInFor(this.ctx.storage, member);
    if (!library) return Response.json({ error: "the library is not ready" }, { status: 503 });
    const response = await library(request, this.memberEnv(member), {
      waitUntil: (promise) => this.ctx.waitUntil(promise),
      passThroughOnException: () => {},
      props: {},
    } as ExecutionContext);
    // The member is here: what is due for them is looked at soon.
    await this.arm();
    return response;
  }

  /**
   * Runs statements for code that is not in this store: another object (the Librarian's) or the
   * Worker itself, which reach a library here through `libraryOf` (`remote.ts`, decision 1006).
   * Several statements are one transaction, as a batch is in D1. The same guard holds as for a
   * route: a statement that reaches a table of the register is refused.
   */
  async statements(
    member: string,
    asked: { sql: string; values: Bound[] }[],
    how: "rows" | "raw" | "raw-named" = "rows",
  ): Promise<{ rows: unknown[] } | { failed: string }> {
    // What fails is answered, not thrown: the caller throws it where the statement was written,
    // and an object that threw would be taken for one that broke.
    try {
      if (!(await this.isOf(member))) return { failed: "D1_ERROR: not this member's store" };
      if (!this.wakes()) return { failed: "D1_ERROR: the store is not up to date" };
      standInFor(this.ctx.storage, member);
      const db = this.database();
      const prepared = asked.map(({ sql, values }) => db.prepare(sql).bind(...values));
      const only = prepared[0];
      if (how !== "rows") {
        if (!only || prepared.length !== 1)
          return { failed: "D1_ERROR: raw rows of one statement" };
        return { rows: await (how === "raw-named" ? only.raw({ columnNames: true }) : only.raw()) };
      }
      const rows = only && prepared.length === 1 ? [await only.all()] : await db.batch(prepared);
      if (this.marked) await this.arm();
      return { rows };
    } catch (error) {
      return { failed: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Whether the register says this member's library lives here. `settled`: and its rows have
   * left the database, which the mover deletes after it turned the flag (decision 1158). Until
   * then the database's rows are still counted there, and the store tells nothing.
   */
  private async lives(member: string, settled = false): Promise<boolean> {
    const given = standIns?.() ?? {};
    const row = await (given.DB ?? this.env.DB)
      .prepare(
        `SELECT store, EXISTS (SELECT 1 FROM store_moves m WHERE m.user_id = users.id
           AND m.ended_at IS NULL) AS leaving FROM users WHERE id = ?`,
      )
      .bind(member)
      .first<{ store: string; leaving: number }>();
    const own = row?.store === "own";
    // Noted here too, for the day the register is lost (`holds`).
    if (own && !this.noted) {
      await this.ctx.storage.put(HOLDS, true);
      this.noted = true;
    }
    return own && !(settled && row?.leaving);
  }
  private noted = false;

  /**
   * Whether a library lives here, as this store itself knows: it noted so when the register
   * last said so. For the keeper, which puts a lost register back from a backup that may be
   * older than the move (decision 1159): the store is then the only one that knows.
   * The note is made only when the register says `own`, and from `own` nothing leads back: a
   * move that fails does so before the turn (decision 1158), and an account that goes empties
   * the store, note and all. So there is nothing to take the note back for. Taking it back when
   * the register says `shared` would be worse than leaving it: a register put back from an old
   * day says `shared` of a moved library until the restore has set it right.
   */
  async holds(member: string): Promise<boolean> {
    // Asked without `isOf`, which notes the member: a store that was never used stays empty.
    const name = this.ctx.id.name;
    if (name !== undefined && name !== member) return false;
    const kept = await this.ctx.storage.get<string>("member");
    if (kept !== undefined && kept !== member) return false;
    return (await this.ctx.storage.get<boolean>(HOLDS)) === true;
  }

  /**
   * Empties the store for the mover (#560), before a copy begins and after one that failed. A
   * store whose library lives in it is never emptied this way, whoever says otherwise: it asks
   * the register for itself, and then its own note (`holds`), because a register that was put
   * back to an earlier moment says `shared` or `moving` of a library that is nowhere but here
   * (decision 1500). What it told the statistics is taken back, as when an account goes.
   */
  async clear(member: string): Promise<boolean> {
    if (!(await this.isOf(member)) || (await this.lives(member)) || (await this.holds(member)))
      return false;
    const given = standIns?.() ?? {};
    await untellStatistics(given.DB ?? this.env.DB, await this.ctx.storage.get<Told>(TOLD));
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.awake = false;
    this.marked = false;
    this.noted = false;
    return true;
  }

  /**
   * The count and the sum of a table's rows after the row numbered `after`, added to `to`, for
   * the mover's comparison with the database (`addRows` in `moves.ts`). `last` is where the next
   * call goes on, or null at the table's end. Null: another member's store.
   */
  async sum(
    member: string,
    table: string,
    after: number,
    to: Sum,
  ): Promise<{ sum: Sum; last: number | null } | null> {
    if (!(await this.isOf(member))) return null;
    if (PLACE[table] !== "store") return null;
    this.wake();
    // The member's rows alone: a store also holds the rows every library begins with. Several
    // pages to a call, since a call is what the mover's step has few of, and a page at a time,
    // since a page's rows are held in memory.
    let sum = to;
    let last = after;
    for (let page = 0; page < SUM_PAGES; page++) {
      const rows = this.ctx.storage.sql
        .exec(
          `SELECT rowid AS "rowid:", * FROM ${table} WHERE user_id = ? AND rowid > ?
           ORDER BY rowid LIMIT ${SUM_ROWS}`,
          member,
          last,
        )
        .toArray() as Record<string, unknown>[];
      const plain = rows.map((row) => {
        last = row["rowid:"] as number;
        const { "rowid:": _, ...values } = row;
        return values;
      });
      sum = addRows(sum, plain);
      if (rows.length < SUM_ROWS) return { sum, last: null };
    }
    return { sum, last };
  }

  /**
   * The library lives here from now on (the mover turned the flag): the store looks at its
   * scheduled work soon, which also tells the statistics for the first time.
   */
  async begin(member: string): Promise<boolean> {
    if (!(await this.isOf(member)) || !(await this.lives(member))) return false;
    await this.arm();
    return true;
  }

  /**
   * The admin's "Run now" of a step (decision 370), for this store's library: the look the alarm
   * makes, made now, with the step's own meaning of "now" (material is compiled before it has
   * settled, a subscription is checked before it is due, a member who is away is read for). The
   * alarm is set by what the look found, as after any other. False for another member's store,
   * or when the look failed.
   */
  async lookNow(member: string, job: JobName): Promise<boolean> {
    if (!(await this.isOf(member)) || !this.wakes()) return false;
    standInFor(this.ctx.storage, member);
    const at = Date.now();
    try {
      const env = this.memberEnv(member);
      const look = await memberSchedule(env, member, at, undefined, job);
      const upkeep = await memberUpkeep(env, member, at, job, storeFailed);
      const next =
        look.next === null ? upkeep : upkeep === null ? look.next : Math.min(look.next, upkeep);
      const set = await this.ctx.storage.getAlarm();
      if (next !== null && (set === null || next < set)) await this.ctx.storage.setAlarm(next);
      return true;
    } catch (error) {
      storeFailed("run-now", error);
      return false;
    }
  }

  /**
   * Empties the store of an account that is being deleted (decision 805). As the Librarian's
   * object does, it asks the register for itself whether the account's time to undo has passed,
   * so no caller can empty a library that is still somebody's. False: it has not, or this is
   * another member's store, and nothing was deleted. "more": the library's vectors are not all
   * gone yet, the store is still whole, and the next call goes on.
   */
  async forget(member: string): Promise<boolean | "more"> {
    const due = await this.env.DB.prepare(
      "SELECT 1 AS due FROM users WHERE id = ? AND removal_at IS NOT NULL AND removal_at <= ?",
    )
      .bind(member, Date.now())
      .first<{ due: number }>();
    if (!due || !(await this.isOf(member))) return false;
    if (!(await this.forgetVectors(member))) return "more";
    // What it told the statistics it holds is taken back first: its items and pages go now.
    await untellStatistics(this.env.DB, await this.ctx.storage.get<Told>(TOLD));
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.awake = false;
    this.marked = false;
    this.noted = false;
    return true;
  }

  /**
   * Deletes the vectors of the library this store holds, before the rows that name them go: a
   * vector is `<kind>:<row id>`, and nothing else knows a row's id once the store is empty. It
   * does a part a call and notes how far it got, so a library of any size is done in the end.
   * False: more are left for the next call.
   */
  private async forgetVectors(member: string): Promise<boolean> {
    const sql = this.ctx.storage.sql;
    // A store no library ever lived in has no tables, and is not given any to look through.
    if (sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'items'").toArray().length === 0)
      return true;
    const { DB, VECTORS: vectors } = this.memberEnv(member);
    // First the passages of its texts, whose number is in the items.
    if (!(await removeAllPassages(DB, vectors, member, FORGET_CALLS)).done) return false;
    const tables = Object.entries(VECTOR_KINDS);
    let { table, after } = (await this.ctx.storage.get<{ table: number; after: string }>(
      FORGETTING,
    )) ?? { table: 0, after: "" };
    for (let calls = 0; table < tables.length; ) {
      if (calls >= FORGET_CALLS) return false;
      const [name, kinds] = tables[table] as (typeof tables)[number];
      const ids = sql
        .exec(
          `SELECT id FROM ${name} WHERE user_id = ? AND id > ? ORDER BY id LIMIT ${FORGET_ROWS}`,
          member,
          after,
        )
        .toArray()
        .map((row) => row.id as string);
      for (const kind of kinds) {
        await deleteVectors(
          vectors,
          ids.map((id) => ({ kind, id })),
        );
        calls++;
      }
      if (ids.length < FORGET_ROWS) {
        table++;
        after = "";
      } else after = ids.at(-1) as string;
      await this.ctx.storage.put(FORGETTING, { table, after });
    }
    return true;
  }

  /** The migrations this store has applied, and the place it lives in. */
  async state(): Promise<{ schema: string[]; jurisdiction: string | null }> {
    this.wake();
    return { schema: schemaOf(this.ctx.storage), jurisdiction: this.ctx.id.jurisdiction ?? null };
  }
}
