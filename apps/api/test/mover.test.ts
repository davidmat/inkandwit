import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { MOVE_STUCK_MS } from "@library/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { portalStores } from "../src/admin-stores";
import { forgetSessions, SESSION_CHECK_MS } from "../src/auth";
import { runJob } from "../src/jobs";
import { storeOf } from "../src/store/door";
import { useStoreBindings } from "../src/store/member-store";
import {
  askMove,
  MOVE_RESTARTS,
  moveOrder,
  moveStep,
  SETTLE_MS,
  useStepCalls,
} from "../src/store/moves";
import { tablesOf } from "../src/store/places";
import { libraryOf } from "../src/store/remote";
import { addRows, NO_ROWS } from "../src/store/sums";
import { call, createUser, drainQueue, queued, settleBackground, testEnv } from "./helpers";
import { CANARY, seed } from "./isolation-seed";
import { emptyStore } from "./store-copy";

/**
 * The mover (#560, decision 1158): a library goes from the database into its member's store, and
 * is then in one place only. Each test moves a library of its own and puts the account back.
 */

/** Every row of a member's library in one place, a table at a time. */
async function kept(member: string, db: D1Database): Promise<Record<string, string[]>> {
  const rows: Record<string, string[]> = {};
  for (const table of tablesOf("store")) {
    const { results } = await db
      .prepare(`SELECT * FROM ${table} WHERE user_id = ?`)
      .bind(member)
      .all<Record<string, unknown>>();
    rows[table] = results.map((row) => JSON.stringify(row)).sort();
  }
  return rows;
}
const count = (rows: Record<string, string[]>) => Object.values(rows).flat().length;
const store = (member: string) => libraryOf(testEnv, member, "own");

const move = (member: string) =>
  env.DB.prepare("SELECT * FROM store_moves WHERE user_id = ?").bind(member).first<{
    state: string;
    reason: string | null;
    restarts: number;
    tries: number;
    rows: number;
    table_at: number;
    counts: string;
    ended_at: number | null;
  }>();
const flagOf = (member: string) =>
  env.DB.prepare("SELECT store FROM users WHERE id = ?").bind(member).first<string>("store");

/** The move's steps, a minute apart, until it has ended or `until` says so. */
async function drive(member: string, until?: (state: string) => boolean): Promise<void> {
  let at = Date.now();
  for (let step = 0; step < 200; step++) {
    const state = (await move(member))?.state ?? "none";
    if (until?.(state)) break;
    at += 60_000;
    const next = await moveStep(testEnv, member, at);
    if ("ended" in next) break;
  }
  // What the steps sent to themselves.
  for (let i = queued.length - 1; i >= 0; i--) if (queued[i]?.stage === "move") queued.splice(i, 1);
  forgetSessions();
}

describe.skipIf(Boolean(env.STORE))("the mover", () => {
  const members: string[] = [];
  const member = async (name: string) => {
    const user = await createUser(name);
    members.push(user.id);
    const library = await seed(user);
    await settleBackground();
    queued.length = 0;
    return { ...user, library };
  };

  beforeAll(() => {
    useStoreBindings(() => ({ AI: testEnv.AI, VECTORS: testEnv.VECTORS, INGEST: testEnv.INGEST }));
  });
  afterAll(async () => {
    // A store's rows are not the next test's.
    for (const id of members) await emptyStore(id);
    useStoreBindings(null);
  });

  it("moves a library: every row is in the store, and none is left in the database", async () => {
    const alice = await member("Alice, moving");
    const before = await kept(alice.id, env.DB);
    expect(count(before)).toBeGreaterThan(20);
    expect(JSON.stringify(before)).toContain(CANARY);
    const reads = ["/shelves", "/items", `/items/${alice.library.item}`, "/pages", "/activity"];
    const answered = await Promise.all(
      reads.map(async (path) => (await call(path, { cookie: alice.cookie })).text()),
    );

    expect(await askMove(testEnv, alice.id)).toBe(true);
    // Asked twice, it is one move.
    expect(await askMove(testEnv, alice.id)).toBe(false);
    await drive(alice.id);

    expect(await flagOf(alice.id)).toBe("own");
    expect(await move(alice.id)).toMatchObject({ state: "done", reason: null, restarts: 0 });
    expect((await move(alice.id))?.rows).toBe(count(before));
    expect(await kept(alice.id, store(alice.id))).toEqual(before);
    expect(count(await kept(alice.id, env.DB))).toBe(0);
    // The row of the move says nothing of the library.
    expect(JSON.stringify(await move(alice.id))).not.toContain(CANARY);

    // The member reads what they read before, and changes it again.
    const now = await Promise.all(
      reads.map(async (path) => (await call(path, { cookie: alice.cookie })).text()),
    );
    const said = (text: string) => text.replace(/"asOf":\d+/g, "");
    expect(now.map(said)).toEqual(answered.map(said));
    const changed = await call(`/items/${alice.library.item}`, {
      method: "PATCH",
      cookie: alice.cookie,
      body: JSON.stringify({ doNotProcess: true }),
    });
    expect(changed.status).toBe(200);
    await settleBackground();
    // What is deleted for good from now on was never in the database to come back from.
    expect(count(await kept(alice.id, env.DB))).toBe(0);
    // A library in its store is not moved again.
    expect(await askMove(testEnv, alice.id)).toBe(false);
  }, 120_000);

  it("leaves a mark for a page shared with the admin, so the portal still finds it", async () => {
    const bea = await member("Bea, sharing");
    const shares = await env.DB.prepare(
      "SELECT id, expires_at FROM reports WHERE user_id = ? AND ended_at IS NULL",
    )
      .bind(bea.id)
      .all<{ id: string; expires_at: number }>();
    expect(shares.results.length).toBe(1);
    await askMove(testEnv, bea.id);
    await drive(bea.id);
    expect(await flagOf(bea.id)).toBe("own");
    const marks = await env.DB.prepare("SELECT id, expires_at FROM report_marks WHERE user_id = ?")
      .bind(bea.id)
      .all();
    expect(marks.results).toEqual(shares.results);
  }, 120_000);

  it("begins again when a row changed after it was copied, and ends with the change", async () => {
    const cy = await member("Cy, changed meanwhile");
    await askMove(testEnv, cy.id);
    await drive(cy.id, (state) => state === "checking");
    expect((await move(cy.id))?.state).toBe("checking");
    // Work that had not ended when the library closed writes one value.
    await env.DB.prepare("UPDATE items SET title = 'Changed on the way' WHERE id = ?")
      .bind(cy.library.item)
      .run();
    const before = await kept(cy.id, env.DB);
    await drive(cy.id);
    expect(await move(cy.id)).toMatchObject({ state: "done", restarts: 1 });
    expect(await kept(cy.id, store(cy.id))).toEqual(before);
    expect(count(await kept(cy.id, env.DB))).toBe(0);
  }, 120_000);

  it("does not turn the flag when a row came after its table was compared", async () => {
    const dee = await member("Dee, one row more");
    await askMove(testEnv, dee.id);
    await drive(dee.id, (state) => state === "checking");
    // Every table is compared; then a row goes before the flag turns.
    const tables = moveOrder();
    const row = await move(dee.id);
    await env.DB.prepare("DELETE FROM item_tags WHERE user_id = ?").bind(dee.id).run();
    const full: Record<string, number> = {};
    for (const table of tables) {
      const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`)
        .bind(dee.id)
        .first<number>("n");
      full[table] = (n ?? 0) + (table === "item_tags" ? 1 : 0);
    }
    expect(row?.state).toBe("checking");
    await env.DB.prepare("UPDATE store_moves SET table_at = ?, counts = ? WHERE user_id = ?")
      .bind(tables.length, JSON.stringify(full), dee.id)
      .run();
    const before = await kept(dee.id, env.DB);
    await moveStep(testEnv, dee.id, Date.now() + 3600_000);
    // Nothing was deleted, the library is still the database's, and the copy begins again.
    expect(await flagOf(dee.id)).toBe("moving");
    expect(await kept(dee.id, env.DB)).toEqual(before);
    expect(await move(dee.id)).toMatchObject({ state: "waiting", restarts: 1 });
    expect(count(await kept(dee.id, store(dee.id)))).toBe(0);
    await drive(dee.id);
    expect(await move(dee.id)).toMatchObject({ state: "done" });
    expect(await kept(dee.id, store(dee.id))).toEqual(before);
  }, 120_000);

  it("gives the library back to the database when the two places keep differing", async () => {
    const eve = await member("Eve, never the same");
    await askMove(testEnv, eve.id);
    for (let round = 0; round <= MOVE_RESTARTS; round++) {
      await drive(eve.id, (state) => state === "checking");
      await env.DB.prepare("UPDATE items SET title = ? WHERE id = ?")
        .bind(`Round ${round}`, eve.library.item)
        .run();
      await drive(eve.id, (state) => state !== "checking");
    }
    const before = await kept(eve.id, env.DB);
    expect(await move(eve.id)).toMatchObject({ state: "failed", reason: "differs" });
    expect(await flagOf(eve.id)).toBe("shared");
    expect(count(before)).toBeGreaterThan(20);
    expect(count(await kept(eve.id, store(eve.id)))).toBe(0);
    // A store notes a library only once the register says `own`, which a failed move never
    // reached: asked after the register is lost, it does not claim hers.
    expect(await storeOf(testEnv, eve.id).holds(eve.id)).toBe(false);
    // The member changes it again where it is.
    forgetSessions();
    const changed = await call(`/items/${eve.library.item}`, {
      method: "PATCH",
      cookie: eve.cookie,
      body: JSON.stringify({ doNotProcess: true }),
    });
    expect(changed.status).toBe(200);
    await settleBackground();
    // And a move asked for anew goes through.
    const again = await kept(eve.id, env.DB);
    expect(await askMove(testEnv, eve.id)).toBe(true);
    await drive(eve.id);
    expect(await move(eve.id)).toMatchObject({ state: "done", restarts: 0 });
    expect(await kept(eve.id, store(eve.id))).toEqual(again);
  }, 180_000);

  it("goes on with a move that stopped halfway, through the schedule's step", async () => {
    const fay = await member("Fay, halfway");
    const before = await kept(fay.id, env.DB);
    await askMove(testEnv, fay.id);
    await drive(fay.id, (state) => state === "waiting");
    // A step copies and dies: its rows are in the store, and how far it got was not kept.
    await moveStep(testEnv, fay.id, Date.now() + 3600_000);
    expect((await move(fay.id))?.rows).toBe(count(before));
    queued.length = 0;
    await env.DB.prepare(
      `UPDATE store_moves SET state = 'copying', table_at = 0, row_at = 0, counts = '{}',
         lease_until = ?, touched_at = ? WHERE user_id = ?`,
    )
      .bind(Date.now() + 120_000, Date.now(), fay.id)
      .run();
    // A second message meanwhile finds the move held, and does nothing.
    expect(await moveStep(testEnv, fay.id)).toEqual({ ended: "copying" });
    expect(queued).toEqual([]);
    // The schedule leaves a move alone that got somewhere lately, and goes on with one that
    // did not: its message is sent again.
    expect(await runJob(testEnv, "moves", false)).toMatchObject({ sent: 0 });
    await env.DB.prepare("UPDATE store_moves SET lease_until = 0, touched_at = ? WHERE user_id = ?")
      .bind(Date.now() - 3600_000, fay.id)
      .run();
    expect(await runJob(testEnv, "moves", false)).toMatchObject({ sent: 1 });
    expect(queued).toEqual([{ stage: "move", userId: fay.id }]);
    // Through the queue, as it comes: the rows that were copied twice are there once.
    for (let turn = 0; turn < 50 && queued.length; turn++) await drainQueue();
    forgetSessions();
    // Also in the search index, which has no key of its own: the comparison found the two places
    // alike at once.
    expect(before.search_index?.length).toBeGreaterThan(0);
    expect(await move(fay.id)).toMatchObject({ state: "done", restarts: 0 });
    expect(await flagOf(fay.id)).toBe("own");
    expect(await kept(fay.id, store(fay.id))).toEqual(before);
    expect(count(await kept(fay.id, env.DB))).toBe(0);
  }, 180_000);

  it("compares a table too large for one step in several, and deletes it in several", async () => {
    const gil = await member("Gil, with many notes");
    const item = await env.DB.prepare("SELECT id FROM items WHERE user_id = ? LIMIT 1")
      .bind(gil.id)
      .first<string>("id");
    const notes = Array.from({ length: 2100 }, (_, n) => ({ id: crypto.randomUUID(), n }));
    for (let from = 0; from < notes.length; from += 300)
      await env.DB.prepare(
        `INSERT INTO notes (id, user_id, item_id, target_type, target_id, body, created_at, updated_at)
         SELECT j.value ->> 'id', ?1, ?2, 'item', ?2, 'A note, number ' || (j.value ->> 'n'), ?3, ?3
         FROM json_each(?4) j`,
      )
        .bind(gil.id, item, Date.now(), JSON.stringify(notes.slice(from, from + 300)))
        .run();
    const before = await kept(gil.id, env.DB);
    await askMove(testEnv, gil.id);
    await drive(gil.id, (state) => state === "checking");
    // A step may ask ten times: the notes alone take more than that to read in both places.
    useStepCalls(10);
    const midway: { table_at: number; row_at: number; side: string }[] = [];
    const leaving: { flag: string | null; left: number }[] = [];
    try {
      let at = Date.now() + 3600_000;
      for (let step = 0; step < 150; step++) {
        at += 60_000;
        const next = await moveStep(testEnv, gil.id, at);
        const row = await env.DB.prepare(
          "SELECT state, table_at, row_at, sums, tries, restarts FROM store_moves WHERE user_id = ?",
        )
          .bind(gil.id)
          .first<{
            state: string;
            table_at: number;
            row_at: number;
            sums: string;
            tries: number;
            restarts: number;
          }>();
        // No step failed, and none found a difference: a table was gone on with, not begun again.
        expect(row).toMatchObject({ tries: 0, restarts: 0 });
        if (row?.sums)
          midway.push({
            table_at: row.table_at,
            row_at: row.row_at,
            side: (JSON.parse(row.sums) as { side: string }).side,
          });
        if (row?.state === "leaving")
          leaving.push({ flag: await flagOf(gil.id), left: count(await kept(gil.id, env.DB)) });
        if ("ended" in next) break;
      }
    } finally {
      useStepCalls();
    }
    queued.length = 0;
    forgetSessions();
    // It stopped inside the table of the notes, with rows of it read and more to read.
    expect(midway).toContainEqual({
      table_at: moveOrder().indexOf("notes"),
      row_at: expect.any(Number),
      side: "here",
    });
    expect(midway.some((at) => at.row_at > 0)).toBe(true);
    // Its rows left the database in several steps too, after the flag turned: fewer each time.
    expect(leaving.length).toBeGreaterThan(1);
    expect(leaving.every((seen) => seen.flag === "own")).toBe(true);
    const left = leaving.map((seen) => seen.left);
    expect(left).toEqual([...left].sort((a, b) => b - a));
    expect(left[0]).toBeGreaterThan(left.at(-1) as number);
    expect(await move(gil.id)).toMatchObject({ state: "done" });
    expect(await flagOf(gil.id)).toBe("own");
    expect(await kept(gil.id, store(gil.id))).toEqual(before);
    expect(count(await kept(gil.id, env.DB))).toBe(0);
  }, 240_000);

  it("leaves the database's rows whole for as long as an instance may still read them", async () => {
    const jo = await member("Jo, just turned");
    const before = await kept(jo.id, env.DB);
    await askMove(testEnv, jo.id);
    await drive(jo.id, (state) => state === "leaving");
    // The flag has turned, and a Worker's instance that has not heard reads the library here
    // for as long as it trusts a session (`SESSION_CHECK_MS`): every row is still there.
    expect(await flagOf(jo.id)).toBe("own");
    expect(await kept(jo.id, env.DB)).toEqual(before);
    // The store knows by itself from the turn on, for a register that is lost meanwhile.
    expect(await storeOf(testEnv, jo.id).holds(jo.id)).toBe(true);
    const turned = await env.DB.prepare("SELECT turned_at FROM store_moves WHERE user_id = ?")
      .bind(jo.id)
      .first<number>("turned_at");
    // A store that is woken meanwhile tells nothing yet (its rows are still counted here), and
    // looks again soon instead of sleeping until its member comes.
    const joStore = storeOf(testEnv, jo.id);
    await runInDurableObject(joStore, (_, state) => state.storage.setAlarm(Date.now() + 60_000));
    expect(await runDurableObjectAlarm(joStore)).toBe(true);
    const woken = await runInDurableObject(joStore, async (_, state) => ({
      told: await state.storage.get("told"),
      alarm: await state.storage.getAlarm(),
    }));
    expect(woken.told).toBeUndefined();
    expect(woken.alarm).not.toBeNull();
    expect(await moveStep(testEnv, jo.id, (turned as number) + SETTLE_MS - 1000)).toEqual({
      again: 1,
    });
    expect(await kept(jo.id, env.DB)).toEqual(before);
    expect(SETTLE_MS).toBeGreaterThan(SESSION_CHECK_MS);
    expect(await moveStep(testEnv, jo.id, (turned as number) + SETTLE_MS)).toEqual({
      ended: "done",
    });
    queued.length = 0;
    forgetSessions();
    expect(count(await kept(jo.id, env.DB))).toBe(0);
    expect(await kept(jo.id, store(jo.id))).toEqual(before);
  }, 120_000);

  it("waits for a step of the schedule that began before the library closed", async () => {
    const kim = await member("Kim, while a step runs");
    const before = await kept(kim.id, env.DB);
    const began = Date.now();
    // A step that chose its accounts a moment ago, and is still working through them.
    const run = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO job_runs (id, job, trigger, status, queued_at, started_at)
       VALUES (?1, 'encyclopedia', 'cron', 'running', ?2, ?2)`,
    )
      .bind(run, began - 1000)
      .run();
    try {
      await askMove(testEnv, kim.id, began);
      expect(await moveStep(testEnv, kim.id, began)).toEqual({ again: SETTLE_MS / 1000 });
      // Minutes later it still runs: nothing is copied.
      for (const minutes of [2, 5, 10]) {
        expect(await moveStep(testEnv, kim.id, began + minutes * 60_000)).toEqual({ again: 20 });
        expect(await move(kim.id)).toMatchObject({ state: "waiting", rows: 0 });
      }
      // It ended: the copy begins.
      await env.DB.prepare("UPDATE job_runs SET status = 'ok', finished_at = ?2 WHERE id = ?1")
        .bind(run, began + 11 * 60_000)
        .run();
      await moveStep(testEnv, kim.id, began + 11 * 60_000);
      expect((await move(kim.id))?.rows).toBe(count(before));
    } finally {
      await env.DB.prepare("DELETE FROM job_runs WHERE id = ?").bind(run).run();
    }
    queued.length = 0;
    // The move is not gone on with here: the library is the database's again.
    await env.DB.prepare("DELETE FROM store_moves WHERE user_id = ?").bind(kim.id).run();
    await emptyStore(kim.id);
  }, 120_000);

  it("gives back a library that says it is on its way when no move holds it", async () => {
    const ivy = await member("Ivy, stranded");
    const before = await kept(ivy.id, env.DB);
    // Half a copy in the store, and no row of a move: as after a register put back from a backup.
    await askMove(testEnv, ivy.id);
    await drive(ivy.id, (state) => state === "checking");
    expect(count(await kept(ivy.id, store(ivy.id)))).toBe(count(before));
    await env.DB.prepare("DELETE FROM store_moves WHERE user_id = ?").bind(ivy.id).run();
    expect(await runJob(testEnv, "moves", false)).toMatchObject({ freed: 1 });
    forgetSessions();
    expect(await flagOf(ivy.id)).toBe("shared");
    expect(count(await kept(ivy.id, store(ivy.id)))).toBe(0);
    expect(await kept(ivy.id, env.DB)).toEqual(before);
    // One that a move holds is left to its move.
    await askMove(testEnv, ivy.id);
    await drive(ivy.id, (state) => state === "checking");
    expect(await runJob(testEnv, "moves", false)).toMatchObject({ freed: 0 });
    expect(await flagOf(ivy.id)).toBe("moving");
    await drive(ivy.id);
    expect(await flagOf(ivy.id)).toBe("own");
  }, 120_000);

  it("gives a move up for an account that is due to be deleted, and for one that is gone", async () => {
    const gus = await member("Gus, leaving");
    await askMove(testEnv, gus.id);
    await drive(gus.id, (state) => state === "waiting");
    await env.DB.prepare("UPDATE users SET removal_at = ?, paused_at = ? WHERE id = ?")
      .bind(Date.now() - 1000, Date.now() - 1000, gus.id)
      .run();
    await drive(gus.id);
    expect(await move(gus.id)).toMatchObject({ state: "failed", reason: "account" });
    expect(await flagOf(gus.id)).toBe("shared");
    expect(count(await kept(gus.id, store(gus.id)))).toBe(0);
    await env.DB.prepare("UPDATE users SET removal_at = NULL, paused_at = NULL WHERE id = ?")
      .bind(gus.id)
      .run();
    // Nobody's library is moved for the asking of a member the register does not know.
    expect(await askMove(testEnv, "nobody")).toBe(false);
    expect(await moveStep(testEnv, "nobody")).toEqual({ ended: "failed" });
  }, 120_000);

  it("does no scheduled work, and tells no statistics, from a store that is being filled", async () => {
    const hal = await member("Hal, being filled");
    await askMove(testEnv, hal.id);
    await drive(hal.id, (state) => state === "checking");
    const told = () =>
      runInDurableObject(storeOf(testEnv, hal.id), (_, state) => state.storage.get("told"));
    await runInDurableObject(storeOf(testEnv, hal.id), (_, state) =>
      state.storage.setAlarm(Date.now() + 60_000),
    );
    await runDurableObjectAlarm(storeOf(testEnv, hal.id));
    expect(await told()).toBeUndefined();
    // Nor does it say a library lives in it: the keeper asks that when the register is lost.
    expect(await storeOf(testEnv, hal.id).holds(hal.id)).toBe(false);
    await drive(hal.id);
    expect(await flagOf(hal.id)).toBe("own");
    expect(await storeOf(testEnv, hal.id).holds(hal.id)).toBe(true);
    expect(await storeOf(testEnv, hal.id).holds("somebody else")).toBe(false);
    // The mover asked for its first look, which tells.
    expect(await runDurableObjectAlarm(storeOf(testEnv, hal.id))).toBe(true);
    expect(await told()).toBeDefined();
  }, 120_000);

  it("has one message on its way while a step keeps failing, and is counted as stuck", async () => {
    const ona = await member("Ona, stuck");
    await askMove(testEnv, ona.id);
    await drive(ona.id, (state) => state === "leaving");
    // The flag has turned, and the Librarian that worked on the database does not answer.
    const away = () => {
      throw new Error("away");
    };
    const broken = {
      ...testEnv,
      LIBRARIAN: { getByName: away, idFromName: away },
    } as unknown as typeof testEnv;
    const mine = () => queued.filter((m) => m.stage === "move" && m.userId === ona.id).length;
    const before = await portalStores(env.DB, ona.id);
    for (let step = 0; step < 10; step++) {
      // The message that waits is the one that is delivered.
      queued.length = 0;
      await env.DB.prepare("UPDATE store_moves SET touched_at = 0 WHERE user_id = ?")
        .bind(ona.id)
        .run();
      const next = await moveStep(broken, ona.id, Date.now() + 3600_000);
      expect(next).toMatchObject({ again: expect.any(Number) });
      // The schedule looks meanwhile, and sends no second one.
      await runJob(testEnv, "moves", false);
      expect(mine()).toBe(1);
    }
    const later = await portalStores(env.DB, ona.id, Date.now() + MOVE_STUCK_MS + 1000);
    expect(before.stuck).toBe(0);
    expect(later.stuck).toBe(before.open);
    expect(later.stuck).toBeGreaterThan(0);
    // Its store looks less often each time: a minute, then twice as long, an hour at most.
    const hers = storeOf(testEnv, ona.id);
    const waits: number[] = [];
    for (let look = 0; look < 8; look++) {
      const at = Date.now();
      await runInDurableObject(hers, (_, state) => state.storage.setAlarm(at));
      await runDurableObjectAlarm(hers);
      const next = await runInDurableObject(hers, (_, state) => state.storage.getAlarm());
      waits.push(Math.round(((next ?? 0) - at) / 60_000));
    }
    expect(waits).toEqual([1, 2, 4, 8, 16, 32, 60, 60]);
    // What was away is there again: the move ends.
    await drive(ona.id);
    expect(await move(ona.id)).toMatchObject({ state: "done" });
  }, 120_000);

  // A register that was put back to a moment before the move ended (decision 1500): it says
  // `moving` or `shared` of a library that is in its store and nowhere else.
  describe("a library the register forgot", () => {
    const moved = async (name: string) => {
      const user = await member(name);
      const rows = await kept(user.id, env.DB);
      await askMove(testEnv, user.id);
      await drive(user.id);
      expect(await move(user.id)).toMatchObject({ state: "done" });
      expect(await storeOf(testEnv, user.id).holds(user.id)).toBe(true);
      return { id: user.id, rows };
    };
    const says = (id: string, flag: string) =>
      env.DB.prepare("UPDATE users SET store = ? WHERE id = ?").bind(flag, id).run();

    it("is not emptied, whatever the register says", async () => {
      const lou = await moved("Lou, forgotten");
      for (const flag of ["shared", "moving"]) {
        await says(lou.id, flag);
        expect(await storeOf(testEnv, lou.id).clear(lou.id)).toBe(false);
        expect(await kept(lou.id, store(lou.id))).toEqual(lou.rows);
      }
      await says(lou.id, "own");
    }, 120_000);

    it("is left whole by the schedule's step, which names it once", async () => {
      const mia = await moved("Mia, no move left");
      await env.DB.prepare("DELETE FROM store_moves WHERE user_id = ?").bind(mia.id).run();
      await says(mia.id, "moving");
      expect(await runJob(testEnv, "moves", false)).toMatchObject({ freed: 0 });
      expect(await kept(mia.id, store(mia.id))).toEqual(mia.rows);
      // Closed as it was: the database's rows of that day are not changed beside the store's.
      expect(await flagOf(mia.id)).toBe("moving");
      const noted = await move(mia.id);
      expect(noted).toMatchObject({ state: "failed", reason: "holds" });
      await runJob(testEnv, "moves", false);
      expect(await move(mia.id)).toEqual(noted);
      const page = await portalStores(env.DB, mia.id);
      expect(page.failed).toContainEqual({ reason: "holds", libraries: 1 });
    }, 120_000);

    it("ends a move that was under way at any point, with neither copy changed", async () => {
      const ned = await moved("Ned, half a move left");
      for (const state of ["asked", "waiting", "copying", "checking"]) {
        await says(ned.id, state === "asked" ? "shared" : "moving");
        await env.DB.prepare(
          `UPDATE store_moves SET state = ?, table_at = 0, row_at = 0, counts = '{}', sums = '',
             ended_at = NULL, reason = NULL, turned_at = NULL WHERE user_id = ?`,
        )
          .bind(state, ned.id)
          .run();
        expect(await moveStep(testEnv, ned.id, Date.now() + 3600_000)).toEqual({ ended: "failed" });
        expect(await move(ned.id)).toMatchObject({ state: "failed", reason: "holds" });
        expect(await flagOf(ned.id)).toBe(state === "asked" ? "shared" : "moving");
        expect(await kept(ned.id, store(ned.id))).toEqual(ned.rows);
      }
      // Asked for anew in the portal, because the register says `shared`: the same.
      await says(ned.id, "shared");
      expect(await askMove(testEnv, ned.id)).toBe(true);
      await drive(ned.id);
      expect(await move(ned.id)).toMatchObject({ state: "failed", reason: "holds" });
      expect(await kept(ned.id, store(ned.id))).toEqual(ned.rows);
      queued.length = 0;
    }, 120_000);
  });

  it("sums rows the same whatever their order, and differently for one value", () => {
    const a = { id: "a", title: "One", n: 1, blob: [1, 2, 3] };
    const b = { id: "b", title: null, n: 2.5, blob: null };
    expect(addRows(NO_ROWS, [a, b])).toEqual(addRows(addRows(NO_ROWS, [b]), [a]));
    // A blob is the same bytes however the place hands it over.
    const there = { ...a, blob: new Uint8Array([1, 2, 3]).buffer };
    expect(addRows(NO_ROWS, [there])).toEqual(addRows(NO_ROWS, [a]));
    expect(addRows(NO_ROWS, [{ ...a, title: "Ona" }])).not.toEqual(addRows(NO_ROWS, [a]));
    expect(addRows(NO_ROWS, [a, a]).count).toBe(2);
    expect(addRows(NO_ROWS, [a, a])).not.toEqual(addRows(NO_ROWS, [a]));
  });
});
