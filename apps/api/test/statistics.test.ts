/**
 * Statistics (milestone 19, criterion 18; decision 843): the daily roll-up counts what happened
 * over every account together, names nobody, and keeps a closed day's totals when the rows they
 * came from are deleted with their member.
 *
 * The test files share one database, so each test counts days of a year of its own, long before
 * anything another file writes.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runRemovals } from "../src/account-removal";
import { runJob } from "../src/jobs";
import { bookUpkeep } from "../src/ledger";
import { REMOVAL_GRACE_MS } from "../src/members";
import {
  CLOSES_AFTER_MS,
  OPEN_EVERY_MS,
  rollUp,
  statistics,
  storeMeasures,
  type Told,
  tellStatistics,
  untellStatistics,
} from "../src/statistics";
import { storeOf } from "../src/store/door";
import { useStoreBindings } from "../src/store/member-store";
import { askMove, moveStep } from "../src/store/moves";
import { libraryOf } from "../src/store/remote";
import { newId } from "../src/util";
import { createUser, queued, testEnv } from "./helpers";
import { moveToStore } from "./store-copy";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const CANARY = "quokkastat";

/** A member whose account was made at `at`. */
async function memberAt(name: string, at: number) {
  const user = await createUser(name);
  await env.DB.prepare("UPDATE users SET created_at = ? WHERE id = ?").bind(at, user.id).run();
  return user;
}

async function item(userId: string, at: number): Promise<string> {
  const id = newId();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO items (id, user_id, url, title, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'ready', ?, ?)",
    ).bind(id, userId, `https://${CANARY}.example/${id}`, `${CANARY} on counting`, at, at),
    env.DB.prepare(
      "INSERT INTO events (id, user_id, kind, target_type, target_id, created_at) VALUES (?, ?, 'saved', 'item', ?, ?)",
    ).bind(newId(), userId, id, at),
  ]);
  return id;
}

const job = (
  userId: string,
  itemId: string,
  stage: string,
  status: "done" | "failed",
  queuedAt: number,
  endedAt: number,
  error: string | null = null,
) =>
  env.DB.prepare(
    "INSERT INTO jobs (id, user_id, item_id, stage, status, error, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(newId(), userId, itemId, stage, status, error, queuedAt, endedAt)
    .run();

/** The figures of one day, each by its name. */
async function figuresOn(day: number, at: number): Promise<Record<string, number>> {
  const answer = await statistics(env.DB, 1, at);
  expect(answer.days).toEqual([day]);
  return Object.fromEntries(
    Object.entries(answer.figures).map(([name, values]) => [name, values[0] ?? 0]),
  );
}

/** Runs the step until it finds nothing left to count. */
async function settle(at: number): Promise<void> {
  while ((await rollUp(env.DB, at)).days > 0) {}
}

describe("the period before", () => {
  it("is added up only when every day of it was counted whole", async () => {
    const first = Date.UTC(1999, 2, 10);
    const day = (n: number) => first + n * DAY;
    const figure = (n: number, metric: string, value: number) =>
      env.DB.prepare("INSERT INTO stat_days (day, metric, value) VALUES (?, ?, ?)").bind(
        day(n),
        metric,
        value,
      );
    const roll = (n: number, closed: number) =>
      env.DB.prepare(
        "INSERT OR REPLACE INTO stat_rolls (day, closed, rolled_at) VALUES (?, ?, ?)",
      ).bind(day(n), closed, day(n) + DAY);
    await env.DB.batch([
      // The day before the two that are compared with, and the two shown.
      figure(-1, "items.saved", 100),
      figure(0, "items.saved", 3),
      figure(1, "items.saved", 4),
      figure(2, "items.saved", 50),
      figure(0, "members", 5),
      figure(1, "members", 6),
      figure(2, "members", 9),
      roll(0, 1),
      roll(1, 0),
    ]);
    const earlier = async () => (await statistics(env.DB, 2, day(3) + HOUR)).before;
    expect(await earlier()).toBeNull();
    await roll(1, 1).run();
    expect(await earlier()).toEqual({ sums: { "items.saved": 7, members: 11 }, members: 6 });
  });
});

describe("the daily roll-up", () => {
  it("counts what happened in a day over every account, and names nobody", async () => {
    const day = Date.UTC(2001, 4, 20);
    const noon = day + 12 * HOUR;
    const ann = await memberAt("Ann", day + HOUR);
    const bob = await memberAt("Bob", day - 40 * DAY);
    const first = await item(ann.id, day + 2 * HOUR);
    const second = await item(ann.id, day + 3 * HOUR);
    const third = await item(bob.id, day + 4 * HOUR);
    // The day before: not this day's.
    await item(bob.id, day - HOUR);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO highlights (id, user_id, item_id, quote, prefix, suffix, created_at, updated_at) VALUES (?, ?, ?, ?, '', '', ?, ?)",
      ).bind(newId(), ann.id, first, `${CANARY} is marked`, noon - HOUR, noon - HOUR),
      env.DB.prepare(
        "INSERT INTO notes (id, user_id, item_id, target_type, target_id, body, created_at, updated_at) VALUES (?, ?, ?, 'item', ?, ?, ?, ?)",
      ).bind(newId(), ann.id, first, first, `${CANARY} noted`, noon - HOUR, noon - HOUR),
      env.DB.prepare(
        `INSERT INTO run_scores (run_id, user_id, kind, status, started_at, finished_at, model_calls)
         VALUES (?, ?, 'compile', 'done', ?, ?, 5), (?, ?, 'chat', 'failed', ?, ?, 2)`,
      ).bind(newId(), ann.id, noon - 60_000, noon, newId(), bob.id, noon - 30_000, noon),
      env.DB.prepare(
        `INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at, model, duration_ms, fallback)
         VALUES (?1, ?6, 'summarise', 'essential', 900, 100, 1500, ?8, 'first', 1200, 0),
                (?2, ?7, 'summarise', 'essential', 800, 90, 2500, ?8, 'second', 3000, 1),
                (?3, ?7, 'x', 'essential', 7, 0, 35000, ?8, NULL, NULL, 0),
                (?4, ?6, 'transcribe', 'essential', 754, 0, 2000, ?8, NULL, NULL, 0),
                (?5, ?6, 'save', 'essential', 1, 0, 0, ?8, NULL, NULL, 0)`,
      ).bind(newId(), newId(), newId(), newId(), newId(), ann.id, bob.id, noon),
      env.DB.prepare(
        `INSERT INTO job_runs (id, job, trigger, status, queued_at, started_at, finished_at)
         VALUES (?4, 'periodicals', 'cron', 'ok', ?1, ?1, ?2),
                (?5, 'periodicals', 'cron', 'failed', ?1, ?1, ?3)`,
      ).bind(noon - 3000, noon, noon - 2000, newId(), newId()),
    ]);
    // Stages of the pipeline: two done, of which one queued again long after its item was
    // saved, and three that failed, each with an error that holds an address.
    await job(ann.id, first, "extract", "done", noon - 4000, noon);
    await job(ann.id, second, "extract", "done", noon - 40 * DAY, noon);
    await job(
      ann.id,
      first,
      "snapshot",
      "failed",
      noon - 1000,
      noon,
      `${CANARY}.example answered the Library's server with a bot check (Wall) instead of the page.`,
    );
    await job(
      bob.id,
      third,
      "snapshot",
      "failed",
      noon - 1000,
      noon,
      `https://${CANARY}.example/a is not on a public host`,
    );
    await job(bob.id, third, "enrich", "failed", noon - 1000, noon, `something about ${CANARY}`);

    await rollUp(env.DB, noon);
    const figures = await figuresOn(day, noon);
    // What there was at the day's end is counted over the whole database, which other files
    // write to: Bob's save of the day before is in it, and is not one of the day's saves.
    const { members, items, ...daily } = figures;
    expect(members).toBeGreaterThanOrEqual(2);
    expect(items).toBeGreaterThanOrEqual(4);
    delete daily.pages;
    delete daily.bytes;
    // And so are the stores of members another file moved, once one of them looked at its work.
    for (const name of ["stores", "stores.bytes", "stores.near"]) delete daily[name];
    expect(daily).toEqual({
      "members.joined": 1,
      "members.active": 2,
      "items.saved": 3,
      "highlights.made": 1,
      "notes.written": 1,
      "pipeline.extract.done": 2,
      // Only the one that was timed: the other was queued again 40 days on.
      "pipeline.extract.timed": 1,
      "pipeline.extract.ms": 4000,
      "pipeline.snapshot.failed": 2,
      "pipeline.enrich.failed": 1,
      "failures.blocked": 1,
      "failures.address": 1,
      "failures.other": 1,
      "runs.compile": 1,
      "runs.chat": 1,
      "runs.all.failed": 1,
      "runs.all.ms": 90_000,
      "runs.all.calls": 7,
      "calls.summarise": 2,
      "spend.summarise": 4000,
      // How long the two took together, and that the fallback wrote one (decision 1803). A row
      // with no time, as one booked before it was kept, is in no mean.
      "timed.summarise": 2,
      "ms.summarise": 4200,
      "fallback.summarise": 1,
      "calls.x": 1,
      "spend.x": 35_000,
      "x.posts": 7,
      // A transcript's units are the seconds of sound. The save the ledger holds for the day's
      // limit is no call: it is in neither count.
      "calls.transcribe": 1,
      "spend.transcribe": 2000,
      "transcribe.seconds": 754,
      "jobs.periodicals.ok": 1,
      "jobs.periodicals.failed": 1,
      "jobs.periodicals.ms": 4000,
    });
    // Nobody is named and nothing of a library is there: figures by the app's own names.
    const all = JSON.stringify(await statistics(env.DB, 90, noon));
    for (const word of [CANARY, ann.id, bob.id, first, third]) expect(all).not.toContain(word);
    const stored = await env.DB.prepare("SELECT metric FROM stat_days WHERE day = ?")
      .bind(day)
      .all<{ metric: string }>();
    for (const { metric } of stored.results) expect(metric).toMatch(/^[a-z][a-z0-9.-]*$/);
  });

  it("counts a day under way again by the hour, and a day that is over one last time", async () => {
    const day = Date.UTC(2002, 7, 10);
    const noon = day + 12 * HOUR;
    const cy = await memberAt("Cy", day - DAY);
    await item(cy.id, day + HOUR);
    // The first runs also count the ninety days behind, a month of them a run.
    await settle(noon);
    expect((await figuresOn(day, noon))["items.saved"]).toBe(1);

    // Within the hour nothing is counted again, unless the admin asks.
    await item(cy.id, day + 2 * HOUR);
    expect(await rollUp(env.DB, noon + OPEN_EVERY_MS - 1)).toEqual({ days: 0, closed: 0 });
    expect((await figuresOn(day, noon))["items.saved"]).toBe(1);
    expect(await rollUp(env.DB, noon + 60_000, true)).toEqual({ days: 1, closed: 0 });
    expect((await figuresOn(day, noon))["items.saved"]).toBe(2);
    await item(cy.id, day + 3 * HOUR);
    expect(await rollUp(env.DB, noon + 60_000 + OPEN_EVERY_MS)).toEqual({ days: 1, closed: 0 });
    expect((await figuresOn(day, noon))["items.saved"]).toBe(3);
    expect((await statistics(env.DB, 1, noon)).closed).toEqual([false]);

    // Just after midnight the day is still open: a stage that ended at the last moment is in.
    const next = day + DAY;
    await rollUp(env.DB, next + CLOSES_AFTER_MS - 1, true);
    expect((await statistics(env.DB, 2, next)).closed).toEqual([false, false]);
    // Half an hour on it is closed, and nothing counts it again: not the hour, not the admin.
    await item(cy.id, day + 4 * HOUR);
    expect(await rollUp(env.DB, next + CLOSES_AFTER_MS, true)).toEqual({ days: 2, closed: 1 });
    expect((await statistics(env.DB, 2, next)).closed).toEqual([true, false]);
    expect((await figuresOn(day, noon))["items.saved"]).toBe(4);
    await item(cy.id, day + 5 * HOUR);
    await env.DB.prepare("DELETE FROM items WHERE user_id = ? AND created_at = ?")
      .bind(cy.id, day + HOUR)
      .run();
    expect(await rollUp(env.DB, next + 3 * HOUR, true)).toEqual({ days: 1, closed: 0 });
    expect((await figuresOn(day, noon))["items.saved"]).toBe(4);
    // Run twice, it does the same as once.
    const once = await statistics(env.DB, 2, next + 3 * HOUR);
    await rollUp(env.DB, next + 3 * HOUR, true);
    expect(await statistics(env.DB, 2, next + 3 * HOUR)).toEqual({
      ...once,
      rolledAt: next + 3 * HOUR,
    });
  });

  it("keeps a day's totals when a member is removed, and counts the removal", async () => {
    const day = Date.UTC(2003, 2, 3);
    const dee = await memberAt("Dee", day - DAY);
    const saved = await item(dee.id, day + HOUR);
    await item(dee.id, day + 2 * HOUR);
    await job(dee.id, saved, "extract", "done", day + HOUR, day + HOUR + 2000);
    // Her account is closed and past its day when the next day has begun. Nothing was counted
    // yet: the removals step counts first.
    const later = day + DAY + HOUR;
    await env.DB.prepare("UPDATE users SET paused_at = ?1, removal_at = ?1 WHERE id = ?2")
      .bind(later - 1, dee.id)
      .run();
    expect(await runRemovals(testEnv, later)).toMatchObject({ removed: 1, unfinished: 0 });
    const left = await env.DB.prepare(
      "SELECT (SELECT COUNT(*) FROM users WHERE id = ?1) + (SELECT COUNT(*) FROM items WHERE user_id = ?1) AS n",
    )
      .bind(dee.id)
      .first<{ n: number }>();
    expect(left?.n).toBe(0);

    const answer = await statistics(env.DB, 2, later);
    expect(answer.closed).toEqual([true, false]);
    expect(answer.figures["items.saved"]).toEqual([2, 0]);
    expect(answer.figures["pipeline.extract.done"]).toEqual([1, 0]);
    expect(answer.figures["pipeline.extract.ms"]).toEqual([2000, 0]);
    expect(answer.figures["members.removed"]).toEqual([0, 1]);
    // Counted again, the day of the removal keeps the removal, and the day before its totals.
    await rollUp(env.DB, later + 2 * HOUR, true);
    const again = await statistics(env.DB, 2, later);
    expect(again.figures["items.saved"]).toEqual([2, 0]);
    expect(again.figures["members.removed"]).toEqual([0, 1]);
    expect(JSON.stringify(again)).not.toContain(dee.id);
  });

  it("closes a day that has just ended before an account's rows go", async () => {
    const day = Date.UTC(2005, 5, 6);
    const eve = await memberAt("Eve", day - DAY);
    await item(eve.id, day + HOUR);
    // Counted in the evening: the day has its figures and is still open.
    const evening = day + 23 * HOUR;
    await settle(evening);
    const before = await figuresOn(day, evening);
    expect(before["items.saved"]).toBe(1);
    // Ten minutes into the next day her account is past its day, and the day before is not
    // closed yet: its last count would come after her rows are gone.
    const later = day + DAY + 10 * 60_000;
    expect(later).toBeLessThan(day + DAY + CLOSES_AFTER_MS);
    await env.DB.prepare("UPDATE users SET paused_at = ?1, removal_at = ?1 WHERE id = ?2")
      .bind(later - 1, eve.id)
      .run();
    expect(await runRemovals(testEnv, later)).toMatchObject({ removed: 1, unfinished: 0 });
    const answer = await statistics(env.DB, 2, later);
    expect(answer.closed).toEqual([true, false]);
    expect(answer.figures.members?.[0]).toBe(before.members);
    expect(answer.figures.items?.[0]).toBe(before.items);
    expect(answer.figures["items.saved"]).toEqual([1, 0]);
    // The half hour passes and the admin asks for a count: the closed day stays as it was.
    await rollUp(env.DB, day + DAY + CLOSES_AFTER_MS, true);
    const again = await statistics(env.DB, 2, later);
    expect(again.figures.members?.[0]).toBe(before.members);
    // Today, she is no longer among the members.
    expect(again.figures.members?.[1]).toBe((before.members ?? 0) - 1);
    expect(again.figures["members.removed"]).toEqual([0, 1]);
  });

  it("deletes an account only when every day it used is closed", async () => {
    // A day still under way is counted from the tables as they stand, so the day an account's
    // rows go would lose whatever the account did in it. It did nothing in it: an account waits,
    // closed, before it is deleted, and every door sets that wait (`members.test.ts`). A wait
    // under a day and more would let a deletion take an account's own last day out of the totals,
    // so a way to delete an account sooner has to carry its figures first.
    expect(REMOVAL_GRACE_MS).toBeGreaterThanOrEqual(2 * DAY);

    const day = Date.UTC(2008, 1, 4);
    const gail = await memberAt("Gail", day - DAY);
    const hugo = await memberAt("Hugo", day - DAY);
    const saved = await item(gail.id, day + HOUR);
    await job(gail.id, saved, "extract", "done", day + HOUR, day + HOUR + 3000);
    // She closes her account at noon, and it waits its days.
    const closedAt = day + 12 * HOUR;
    const due = closedAt + REMOVAL_GRACE_MS;
    await env.DB.prepare("UPDATE users SET paused_at = ?, removal_at = ? WHERE id = ?")
      .bind(closedAt, due, gail.id)
      .run();
    // On the day her rows go somebody else saves, and the step has counted as it does all along.
    const lastDay = due - (due % DAY);
    await item(hugo.id, lastDay + HOUR);
    await settle(due - HOUR);
    const span = (lastDay - day) / DAY + 1;
    const before = await statistics(env.DB, span, due);
    expect(before.days[0]).toBe(day);
    expect(before.closed[0]).toBe(true);
    expect(before.figures["items.saved"]?.[0]).toBe(1);
    expect(before.figures["pipeline.extract.ms"]?.[0]).toBe(3000);
    expect(before.figures["items.saved"]?.at(-1)).toBe(1);

    expect(await runRemovals(testEnv, due)).toMatchObject({ removed: 1, unfinished: 0 });
    // Counted again with her rows gone: no day lost anything that happened in it.
    await rollUp(env.DB, due + 2 * HOUR, true);
    const after = await statistics(env.DB, span, due + 2 * HOUR);
    const atDaysEnd = ["members", "items", "pages", "bytes"];
    for (const [name, values] of Object.entries(before.figures)) {
      if (!atDaysEnd.includes(name)) expect(after.figures[name], name).toEqual(values);
    }
    expect(after.figures["members.removed"]?.at(-1)).toBe(1);
    // What there is at a day's end is without her from the day she went, and not before.
    expect(after.figures.members?.[0]).toBe(before.figures.members?.[0]);
    expect(after.figures.members?.at(-1)).toBe((before.figures.members?.at(-1) ?? 0) - 1);
    expect(after.figures.items?.at(-1)).toBe((before.figures.items?.at(-1) ?? 0) - 1);
  });

  it("counts what the app read by itself as it happens, and keeps it through every count", async () => {
    const day = Date.UTC(2006, 8, 9);
    const noon = day + 12 * HOUR;
    const fay = await memberAt("Fay", day - DAY);
    // A member's save read four posts: a row of the ledger, hers.
    await env.DB.prepare(
      "INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at) VALUES (?, ?, 'x', 'essential', 4, 0, 18000, ?)",
    )
      .bind(newId(), fay.id, day + HOUR)
      .run();
    // The app brought two old Articles up to date: nobody's rows, only the month's and the day's.
    const month = () =>
      env.DB.prepare("SELECT micro_eur FROM spend_months WHERE month = ?")
        .bind(Date.UTC(2006, 8, 1))
        .first<{ micro_eur: number }>();
    expect(await month()).toBeNull();
    await bookUpkeep(env.DB, 3, 13_500, day + 2 * HOUR);
    await bookUpkeep(env.DB, 6, 27_000, day + 3 * HOUR);
    // A read X answered with nothing is no read to count.
    await bookUpkeep(env.DB, 0, 0, day + 4 * HOUR);
    expect(await month()).toEqual({ micro_eur: 40_500 });
    const upkeep = { "upkeep.x.reads": 2, "upkeep.x.posts": 9, "upkeep.x.spend": 40_500 };
    // Before the first count of the day they are there already.
    expect(await figuresOn(day, noon)).toEqual(upkeep);

    await settle(noon);
    expect(await figuresOn(day, noon)).toMatchObject({
      ...upkeep,
      "calls.x": 1,
      "x.posts": 4,
      "spend.x": 18_000,
    });
    // Counted again and closed, the day keeps them: no count can find them in a table.
    await rollUp(env.DB, noon + 60_000, true);
    await rollUp(env.DB, day + DAY + CLOSES_AFTER_MS, true);
    expect((await statistics(env.DB, 1, noon)).closed).toEqual([true]);
    expect(await figuresOn(day, noon)).toMatchObject({ ...upkeep, "x.posts": 4 });
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM usage WHERE created_at >= ? AND created_at < ?",
      )
        .bind(day, day + DAY)
        .first<{ n: number }>(),
    ).toEqual({ n: 1 });
  });

  it("reads at most ninety days, oldest first, with today last", async () => {
    const at = Date.UTC(2004, 0, 15, 9);
    const answer = await statistics(env.DB, 1000, at);
    expect(answer.days.length).toBe(90);
    expect(answer.days.at(-1)).toBe(Date.UTC(2004, 0, 15));
    expect(answer.days[0]).toBe(Date.UTC(2004, 0, 15) - 89 * DAY);
    expect((await statistics(env.DB, 0, at)).days).toEqual([Date.UTC(2004, 0, 15)]);
    expect((await statistics(env.DB, Number.NaN, at)).days.length).toBe(1);
  });

  it("is a step of the schedule, which counts today", async () => {
    const counts = await runJob(testEnv, "statistics", true);
    expect(counts.days).toBeGreaterThanOrEqual(1);
    const today = Math.floor(Date.now() / DAY) * DAY;
    const roll = await env.DB.prepare("SELECT closed FROM stat_rolls WHERE day = ?")
      .bind(today)
      .first<{ closed: number }>();
    expect(roll).toEqual({ closed: 0 });
  });
});

/**
 * A library in its member's store is in none of the database's tables, so its store tells what
 * it counted (decision 1152, #558).
 */
describe("the statistics of a library in a store", () => {
  // A store that is emptied deletes its library's vectors: from the tests' index, not a real one.
  beforeAll(() =>
    useStoreBindings(() => ({ AI: testEnv.AI, VECTORS: testEnv.VECTORS, INGEST: testEnv.INGEST })),
  );
  afterAll(() => useStoreBindings(null));

  /** An item made at `at` in the library `db`, with the member's "saved" beside it. */
  async function itemIn(db: D1Database, userId: string, at: number): Promise<string> {
    const id = newId();
    await db.batch([
      db
        .prepare(
          "INSERT INTO items (id, user_id, url, title, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'ready', ?, ?)",
        )
        .bind(id, userId, `https://${CANARY}.example/${id}`, `${CANARY} in a store`, at, at),
      db
        .prepare(
          "INSERT INTO events (id, user_id, kind, target_type, target_id, created_at) VALUES (?, ?, 'saved', 'item', ?, ?)",
        )
        .bind(newId(), userId, id, at),
    ]);
    return id;
  }
  const staged = (db: D1Database, userId: string, itemId: string, stage: string, at: number) =>
    db
      .prepare(
        "INSERT INTO jobs (id, user_id, item_id, stage, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'done', ?, ?)",
      )
      .bind(newId(), userId, itemId, stage, at - 1000, at)
      .run();
  /** What the stores told of what there is now, under one name. */
  const holds = async (metric: string) =>
    (
      await env.DB.prepare("SELECT value FROM stat_stores WHERE day = 0 AND metric = ?")
        .bind(metric)
        .first<{ value: number }>()
    )?.value ?? 0;
  const sums = () =>
    env.DB.prepare("SELECT day, metric, value FROM stat_stores ORDER BY day, metric").all();

  it("counts a member in a store beside one in the database, and keeps a closed day", async () => {
    const day = Date.UTC(2009, 2, 10);
    const noon = day + 12 * HOUR;
    // Cy's library is in a store, and the database holds none of it. Dee's is in the database.
    const cy = await memberAt("Cy", day - 40 * DAY);
    await moveToStore(cy.id);
    const dee = await memberAt("Dee", day - 40 * DAY);
    const library = libraryOf(testEnv, cy.id, "own");
    const first = await itemIn(library, cy.id, day + 2 * HOUR);
    await itemIn(library, cy.id, day + 3 * HOUR);
    await staged(library, cy.id, first, "extract", day + 4 * HOUR);
    await item(dee.id, day + 5 * HOUR);

    await settle(noon);
    expect(await figuresOn(day, noon)).toMatchObject({ "items.saved": 1, "members.active": 1 });

    const before = await holds("items");
    const told = await tellStatistics(library, cy.id, {}, noon);
    expect(told[0]).toEqual({ items: 2, pages: 0 });
    expect(await holds("items")).toBe(before + 2);
    await settle(noon + OPEN_EVERY_MS);
    const open = await figuresOn(day, noon + OPEN_EVERY_MS);
    expect(open).toMatchObject({
      "items.saved": 3,
      "members.active": 2,
      "pipeline.extract.done": 1,
      "pipeline.extract.ms": 1000,
    });

    // Told again, it adds nothing: a store tells the difference from what it told.
    const once = await sums();
    expect(await tellStatistics(library, cy.id, told, noon)).toEqual(told);
    expect((await sums()).results).toEqual(once.results);
    // The register holds sums, and no row of one member.
    expect(JSON.stringify(once.results)).not.toContain(cy.id);

    // The day closes. A stage that ended in it and is told only afterwards still counts.
    const later = day + DAY + CLOSES_AFTER_MS + HOUR;
    await settle(later);
    await staged(library, cy.id, first, "enrich", day + 23 * HOUR);
    const late = await tellStatistics(library, cy.id, told, later);
    const closed = await figuresOn(day, day + 23 * HOUR);
    expect(closed).toMatchObject({
      "items.saved": 3,
      "pipeline.extract.done": 1,
      "pipeline.enrich.done": 1,
    });

    // The account goes and its store is emptied: what it holds leaves the sums, the day stays.
    await runInDurableObject(storeOf(testEnv, cy.id), (_, state) =>
      state.storage.put("told", late satisfies Told),
    );
    await env.DB.prepare("UPDATE users SET paused_at = ?1, removal_at = ?1 WHERE id = ?2")
      .bind(Date.now() - 1000, cy.id)
      .run();
    expect(await storeOf(testEnv, cy.id).forget(cy.id)).toBe(true);
    expect(await holds("items")).toBe(before);
    // The account's own rows stay for this test: the removals of another file would take them.
    await env.DB.prepare("UPDATE users SET removal_at = NULL WHERE id = ?").bind(cy.id).run();
    await settle(later + DAY);
    expect(await figuresOn(day, day + 23 * HOUR)).toEqual(closed);
  });

  it("tells of every day since it last told, however long it slept", async () => {
    const day = Date.UTC(2010, 5, 1);
    const fay = await memberAt("Fay", day - 40 * DAY);
    await moveToStore(fay.id);
    const library = libraryOf(testEnv, fay.id, "own");
    const first = await itemIn(library, fay.id, day + HOUR);
    const told = await tellStatistics(library, fay.id, {}, day + 2 * HOUR);
    // A stage ends late that day and nothing looks; the store sleeps for four days.
    await staged(library, fay.id, first, "extract", day + 23 * HOUR);
    await itemIn(library, fay.id, day + 2 * DAY + HOUR);
    const woke = day + 4 * DAY + HOUR;
    await settle(woke);
    const again = await tellStatistics(library, fay.id, told, woke);
    expect(
      Object.keys(again)
        .map(Number)
        .sort((a, b) => a - b),
    ).toEqual([0, day - DAY, day, day + DAY, day + 2 * DAY, day + 3 * DAY, day + 4 * DAY]);
    // The first two days closed while it slept: what it tells now goes into their figures.
    expect(await figuresOn(day, day + HOUR)).toMatchObject({
      "items.saved": 1,
      "pipeline.extract.done": 1,
    });
    expect(await figuresOn(day + 2 * DAY, day + 2 * DAY + HOUR)).toMatchObject({
      "items.saved": 1,
      "members.active": 1,
    });
    // And told once more, nothing is added.
    const sum = await sums();
    await tellStatistics(library, fay.id, again, woke);
    expect((await sums()).results).toEqual(sum.results);
  });

  it("adds nothing to a day that closed before a library was moved into its store", async () => {
    const day = Date.UTC(2011, 8, 5);
    const gus = await memberAt("Gus", day - 40 * DAY);
    const kept = await item(gus.id, day + HOUR);
    // The day is counted from the database, where the library is, and closes.
    const next = day + DAY + CLOSES_AFTER_MS + HOUR;
    await settle(next);
    const closed = await figuresOn(day, day + HOUR);
    expect(closed).toMatchObject({ "items.saved": 1, "members.active": 1 });

    // The library moves. What its store tells first is no difference for a day counted already.
    await moveToStore(gus.id);
    const library = libraryOf(testEnv, gus.id, "own");
    const told = await tellStatistics(library, gus.id, {}, next);
    expect(told[day]).toMatchObject({ "items.saved": 1 });
    expect(await figuresOn(day, day + HOUR)).toEqual(closed);
    // What it tells of that day afterwards is one, and is added.
    await staged(library, gus.id, kept, "extract", day + 23 * HOUR);
    await tellStatistics(library, gus.id, told, next);
    expect(await figuresOn(day, day + HOUR)).toEqual({
      ...closed,
      "pipeline.extract.done": 1,
      "pipeline.extract.ms": 1000,
      "pipeline.extract.timed": 1,
    });
  });

  it("counts a day once when a library moves into its store while the day is open", async () => {
    const day = Date.UTC(2016, 4, 7);
    const noon = day + 12 * HOUR;
    const ida = await memberAt("Ida", day - 40 * DAY);
    await item(ida.id, day + HOUR);
    await item(ida.id, day + 2 * HOUR);
    await settle(noon);
    const open = await figuresOn(day, noon);
    expect(open).toMatchObject({ "items.saved": 2, "members.active": 1 });

    // The mover (#560) takes the rows out of the database in the step that turns the flag, and
    // only then is the store asked to look: what it tells first is what the database lost.
    expect(await askMove(testEnv, ida.id)).toBe(true);
    for (let at = Date.now(), step = 0; step < 50; step++) {
      at += 60_000;
      if ("ended" in (await moveStep(testEnv, ida.id, at))) break;
    }
    for (let i = queued.length - 1; i >= 0; i--)
      if (queued[i]?.stage === "move") queued.splice(i, 1);
    expect(
      await env.DB.prepare("SELECT store FROM users WHERE id = ?").bind(ida.id).first("store"),
    ).toBe("own");
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM items WHERE user_id = ?")
        .bind(ida.id)
        .first("n"),
    ).toBe(0);
    await tellStatistics(libraryOf(testEnv, ida.id, "own"), ida.id, undefined, noon);
    await settle(noon + OPEN_EVERY_MS);
    expect(await figuresOn(day, noon + OPEN_EVERY_MS)).toEqual(open);
  });

  it("is told by the store itself when it looks at its work", async () => {
    const eve = await createUser("Eve");
    const at = Date.now();
    await item(eve.id, at);
    await moveToStore(eve.id);
    const before = await holds("items");
    const stores = await holds("stores");
    const bytes = await holds("stores.bytes");
    await runInDurableObject(storeOf(testEnv, eve.id), (_, state) =>
      state.storage.setAlarm(Date.now() + 60_000),
    );
    expect(await runDurableObjectAlarm(storeOf(testEnv, eve.id))).toBe(true);
    expect(await holds("items")).toBe(before + 1);
    const told = await runInDurableObject(storeOf(testEnv, eve.id), (_, state) =>
      state.storage.get<Told>("told"),
    );
    // With what only the store can say of itself: that it is there, and the size of its SQLite.
    const size = told?.[0]?.["stores.bytes"] ?? 0;
    expect(size).toBeGreaterThan(0);
    expect(told?.[0]).toEqual({
      items: 1,
      pages: 0,
      stores: 1,
      "stores.bytes": size,
      "stores.near": 0,
    });
    expect(await holds("stores")).toBe(stores + 1);
    expect(await holds("stores.bytes")).toBe(bytes + size);
    // The next look has nothing new to tell.
    await runInDurableObject(storeOf(testEnv, eve.id), (_, state) =>
      state.storage.setAlarm(Date.now() + 60_000),
    );
    expect(await runDurableObjectAlarm(storeOf(testEnv, eve.id))).toBe(true);
    expect(await holds("items")).toBe(before + 1);
    expect(await holds("stores")).toBe(stores + 1);
  });

  it("says a store is near what one holds from seven tenths of it, and takes it back", async () => {
    expect(storeMeasures(6_999_999_999)).toEqual({
      stores: 1,
      "stores.bytes": 6_999_999_999,
      "stores.near": 0,
    });
    expect(storeMeasures(7_000_000_000)["stores.near"]).toBe(1);
    const ida = await createUser("Ida");
    await moveToStore(ida.id);
    const library = libraryOf(testEnv, ida.id, "own");
    const [stores, near, bytes] = [
      await holds("stores"),
      await holds("stores.near"),
      await holds("stores.bytes"),
    ];
    const at = Date.now();
    const told = await tellStatistics(library, ida.id, {}, at, storeMeasures(8_000_000_000));
    expect(await holds("stores")).toBe(stores + 1);
    expect(await holds("stores.near")).toBe(near + 1);
    expect(await holds("stores.bytes")).toBe(bytes + 8_000_000_000);
    // It shrank: the difference is told, and it is no longer near.
    const next = await tellStatistics(library, ida.id, told, at, storeMeasures(1_000_000));
    expect(await holds("stores.near")).toBe(near);
    expect(await holds("stores.bytes")).toBe(bytes + 1_000_000);
    // And an emptied store is no store.
    await untellStatistics(testEnv.DB, next);
    expect(await holds("stores")).toBe(stores);
    expect(await holds("stores.bytes")).toBe(bytes);
  });
});
