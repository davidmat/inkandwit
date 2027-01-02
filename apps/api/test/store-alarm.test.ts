/**
 * A store's alarm does its member's scheduled work (decision 998, #557): what the schedule's
 * steps do for the accounts they choose from the shared database is done by the store for the
 * one member it belongs to, and a member who is away wakes no store (decision 990).
 */
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { stagesAgain } from "../src/again";
import { type AgentRuntime, librarianOf } from "../src/agent/runtime";
import { librarianSchedule, memberSchedule, publicistSchedule } from "../src/agent/schedule";
import { pendingStatements, SETTLE_MS } from "../src/encyclopedia/pending";
import { askStores, runJob } from "../src/jobs";
import { runSchedule } from "../src/periodicals";
import { stalledStages } from "../src/pipeline";
import { ageColumn, ERASABLE } from "../src/retention";
import { storeOf } from "../src/store/door";
import { useStoreBindings } from "../src/store/member-store";
import { libraryOf, memberEnv } from "../src/store/remote";
import { TICK_MS } from "../src/store/upkeep";
import { faux } from "./agent";
import { call, createUser, queued, resetModels, settleBackground, testEnv } from "./helpers";
import { type Library, seed } from "./isolation-seed";
import { moveToStore } from "./store-copy";

const DAY = 86_400_000;
/**
 * A store that has nothing to do before its library's history is past its period (half a year
 * for what was opened and read, a year for the rest) sleeps, for these tests' purposes.
 */
const asleep = (next: number | null, at = Date.now()) => next === null || next > at + 100 * DAY;

describe("a store's alarm", () => {
  let alice: { id: string; cookie: string };
  let library: Library;
  const store = () => storeOf(env, alice.id);
  const alarm = () => runInDurableObject(store(), (_store, state) => state.storage.getAlarm());
  const noAlarm = () => runInDurableObject(store(), (_store, state) => state.storage.deleteAlarm());
  const own = () => libraryOf(env, alice.id, "own");
  /** Marks new material from outside the store, as a stage of the queue or the Librarian does. */
  const mark = (at: number) => {
    const db = own();
    return db.batch(pendingStatements(db, alice.id, "item", library.item, "saved", at));
  };
  /** The kinds of run the member's Librarian was asked for, each settled. */
  const runs = async () => {
    const stub = librarianOf(env, alice.id, "own");
    const kinds: string[] = [];
    for (const run of await stub.runs()) {
      await stub.settle(run.id);
      kinds.push(run.kind);
    }
    return kinds.sort();
  };
  /** The stores' own events written from now on, each with its part; no other word is in them. */
  const events = () => {
    const written = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => written.mockRestore());
    return () =>
      written.mock.calls.flatMap(([first]) => {
        const name = (first as Record<string, string> | undefined)?.["event.name"];
        if (!name?.startsWith("store.")) return [];
        const { message, "event.name": _, part, ...more } = first as Record<string, string>;
        expect(message).toMatch(/^A store('s own work failed \([a-z-]+\)| stopped looking at)/);
        expect(more).toEqual({});
        return [part ? `${name} ${part}` : name];
      });
  };
  const account = (set: string, ...values: unknown[]) =>
    env.DB.prepare(`UPDATE users SET ${set} WHERE id = ?`)
      .bind(...values, alice.id)
      .run();

  beforeAll(async () => {
    resetModels();
    useStoreBindings(() => ({ AI: testEnv.AI, VECTORS: testEnv.VECTORS, INGEST: testEnv.INGEST }));
    alice = await createUser("Alice, whose store keeps time");
    library = await seed(alice);
    await settleBackground();
    await moveToStore(alice.id);
    // The library's comments were answered: one that waits has a test of its own.
    await own()
      .prepare("UPDATE page_comments SET state = 'answered' WHERE user_id = ?")
      .bind(alice.id)
      .run();
    await noAlarm();
  });
  afterAll(() => useStoreBindings(null));

  it("is set by the member's own request and by new material, and by nothing else", async () => {
    // Somebody else's look at the library sets none.
    await own().prepare("SELECT COUNT(*) FROM items WHERE user_id = ?").bind(alice.id).first();
    await own()
      .prepare("UPDATE items SET updated_at = updated_at WHERE user_id = ?")
      .bind(alice.id)
      .run();
    expect(await alarm()).toBeNull();
    // The member is here: what is due for them is looked at once things have settled.
    const before = Date.now();
    expect((await call("/shelves", { cookie: alice.cookie })).status).toBe(200);
    const set = (await alarm()) as number;
    expect(set).toBeGreaterThanOrEqual(before + SETTLE_MS);
    expect(set).toBeLessThanOrEqual(Date.now() + SETTLE_MS);
    // An alarm that is set for sooner stays where it is.
    await call("/shelves", { cookie: alice.cookie });
    expect(await alarm()).toBe(set);
    // New material, marked by whoever works on the library from outside (a stage, the Librarian).
    await noAlarm();
    await mark(Date.now());
    expect(await alarm()).toBeGreaterThanOrEqual(before + SETTLE_MS);
  });

  it("does what is due for its member, and looks again while there is work", async () => {
    faux.setResponses(Array.from({ length: 40 }, () => fauxAssistantMessage("Done.")));
    const at = Date.now();
    // Everything is due: nothing ran yet, and the mark has settled.
    await account(
      "seen_at = ?, librarian_review_at = NULL, publicist_pitch_at = NULL, encyclopedia_upkeep_at = NULL",
      at,
    );
    await own()
      .prepare("UPDATE encyclopedia_pending SET created_at = ?, taken_at = NULL WHERE user_id = ?")
      .bind(at - SETTLE_MS - 1000, alice.id)
      .run();
    await runInDurableObject(store(), (_store, state) => state.storage.setAlarm(Date.now()));
    expect(await runDurableObjectAlarm(store())).toBe(true);
    const kinds = await runs();
    await settleBackground();
    queued.length = 0;
    // The day's review (its run is the insights'), the settled material and the Encyclopedia's upkeep.
    expect(kinds).toEqual(expect.arrayContaining(["compile", "insights", "upkeep"]));
    // The account's row, in the register, says the review was done.
    const row = await env.DB.prepare("SELECT librarian_review_at AS review FROM users WHERE id = ?")
      .bind(alice.id)
      .first<{ review: number | null }>();
    expect(row?.review).toBeGreaterThan(at);
    // The member is around, so the store looks again at the schedule's next step.
    const next = (await alarm()) as number;
    expect(next).toBeGreaterThan(at);
    expect(next).toBeLessThanOrEqual(Date.now() + TICK_MS);
  }, 120_000);

  it("does its library's housekeeping, and none of the copy the database has", async () => {
    const at = Date.now();
    await account("seen_at = ?", at);
    const db = own();
    const job = (target: string, status: string, updated: number, again: number | null) =>
      db
        .prepare(
          `INSERT INTO jobs (id, user_id, item_id, stage, target_id, status, attempts, created_at,
             updated_at, again_at, again) VALUES (?, ?, ?, 'connect', ?, ?, 1, ?, ?, ?, 1)`,
        )
        .bind(crypto.randomUUID(), alice.id, library.item, target, status, updated, updated, again);
    await db.batch([
      // A stage that never finished, and one that failed and is to be tried again.
      job("stalled-in-store", "queued", at - DAY, null),
      job("again-in-store", "failed", at - DAY, at - 1),
      db
        .prepare("UPDATE cards SET state = 'new', fades_at = ? WHERE user_id = ? AND id = ?")
        .bind(at - 1, alice.id, library.card),
      db
        .prepare("UPDATE sources SET next_check_at = ?, failures = 0 WHERE user_id = ? AND id = ?")
        .bind(at - 1, alice.id, library.source),
      db
        .prepare("UPDATE chat_messages SET created_at = ? WHERE user_id = ? AND id = ?")
        .bind(at - 8 * DAY, alice.id, library.chat),
    ]);
    const copy = async () =>
      JSON.stringify(
        await env.DB.batch(
          ["jobs", "cards", "sources", "chat_messages", "entries"].map((table) =>
            env.DB.prepare(`SELECT * FROM ${table} WHERE user_id = ? ORDER BY id`).bind(alice.id),
          ),
        ).then((answers) => answers.map((answer) => answer.results)),
      );
    const before = await copy();
    queued.length = 0;
    await runInDurableObject(store(), (_store, state) => state.storage.setAlarm(Date.now()));
    expect(await runDurableObjectAlarm(store())).toBe(true);
    await runs();
    const sent = queued.map((message) => message as Record<string, unknown>);
    queued.length = 0;
    // Both stages are on their way again, the second as another try.
    expect(sent).toContainEqual(
      expect.objectContaining({ stage: "connect", userId: alice.id, itemId: library.item }),
    );
    expect(sent.filter((message) => message.stage === "connect")).toHaveLength(2);
    expect(sent.some((message) => message.stage === "connect" && message.again === 1)).toBe(true);
    // The subscription that was due is checked.
    expect(sent).toContainEqual({ stage: "check", userId: alice.id, sourceId: library.source });
    const kept = await db.batch<Record<string, unknown>>([
      db
        .prepare("SELECT state FROM cards WHERE user_id = ? AND id = ?")
        .bind(alice.id, library.card),
      db
        .prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE user_id = ? AND id = ?")
        .bind(alice.id, library.chat),
      db
        .prepare("SELECT next_check_at AS due FROM sources WHERE user_id = ? AND id = ?")
        .bind(alice.id, library.source),
    ]);
    // The card nobody touched has faded, and the Chat message of last week is gone.
    expect(kept[0]?.results[0]?.state).toBe("faded");
    expect(kept[1]?.results[0]?.n).toBe(0);
    expect(kept[2]?.results[0]?.due).toBeGreaterThan(at);
    // The rows the database still has of this library are nobody's work.
    expect(await copy()).toBe(before);
    // The shared schedule's steps leave them alone too.
    await stalledStages(testEnv, at);
    await stagesAgain(testEnv, at);
    await runSchedule(testEnv, at);
    expect(
      queued.filter((message) => (message as { userId?: string }).userId === alice.id),
    ).toEqual([]);
    expect(await copy()).toBe(before);
    queued.length = 0;
  }, 120_000);

  it("is awake for what waits in the library, and for a member's subscriptions for a month", async () => {
    const at = Date.now();
    const db = own();
    const look = async () => {
      await runInDurableObject(store(), (_store, state) => state.storage.setAlarm(Date.now()));
      expect(await runDurableObjectAlarm(store())).toBe(true);
      await runs();
      queued.length = 0;
      return alarm();
    };
    // Nothing on its way, nothing to try again, no card that will fade, no material that waits.
    await db.batch([
      db
        .prepare("UPDATE jobs SET status = 'done', again_at = NULL WHERE user_id = ?")
        .bind(alice.id),
      db.prepare("UPDATE cards SET state = 'dismissed' WHERE user_id = ?").bind(alice.id),
      db
        .prepare("UPDATE encyclopedia_pending SET taken_at = ? WHERE user_id = ?")
        .bind(at, alice.id),
      db
        .prepare("UPDATE sources SET next_check_at = ? WHERE user_id = ?")
        .bind(at + 2 * DAY, alice.id),
    ]);
    // Away for four days: the Librarian is not asked, and the subscription is still read.
    await account("seen_at = ?", at - 4 * DAY);
    expect(await look()).toBe(at + 2 * DAY);
    // A member's request brings a look that is far off nearer.
    expect((await call("/shelves", { cookie: alice.cookie })).status).toBe(200);
    expect(await alarm()).toBeLessThanOrEqual(Date.now() + SETTLE_MS);
    // Away for more than the month an entry lives: nothing is read for nobody. What still wakes
    // the store is the page it shares with the admin, on the day the share runs out.
    await account("seen_at = ?", at - 31 * DAY);
    await db
      .prepare("UPDATE reports SET expires_at = ? WHERE user_id = ? AND ended_at IS NULL")
      .bind(at + 5 * DAY, alice.id)
      .run();
    expect(await look()).toBe(at + 5 * DAY);
    // Stopped, the share's row leaves at the next look, and nothing is left to wake for.
    await db
      .prepare("UPDATE reports SET ended_at = ?, note = '' WHERE user_id = ?")
      .bind(at, alice.id)
      .run();
    expect(asleep(await look(), at)).toBe(true);
    expect(
      (await db.prepare("SELECT 1 FROM reports WHERE user_id = ?").bind(alice.id).all()).results,
    ).toEqual([]);
    // A stage that will never be tried again keeps nobody awake: its item is in Deleted, or its
    // page waits for rendering to be switched on.
    const deleted = crypto.randomUUID();
    await db.batch([
      db
        .prepare(
          `INSERT INTO items (id, user_id, url, title, status, shelf, created_at, updated_at, deleted_at)
           SELECT ?, user_id, url || '#gone', title, status, shelf, created_at, updated_at, ?
           FROM items WHERE user_id = ? AND id = ?`,
        )
        .bind(deleted, at - DAY, alice.id, library.item),
      db
        .prepare(
          `INSERT INTO jobs (id, user_id, item_id, stage, target_id, status, attempts, created_at,
             updated_at, again_at, again) VALUES (?, ?, ?, 'connect', 'of-a-deleted-item', 'failed', 1, ?, ?, ?, 1)`,
        )
        .bind(crypto.randomUUID(), alice.id, deleted, at - DAY, at - DAY, at - 1),
      db
        .prepare(
          `INSERT INTO jobs (id, user_id, item_id, stage, target_id, status, attempts, created_at,
             updated_at) VALUES (?, ?, ?, 'snapshot', '', 'queued', 1, ?, ?)`,
        )
        .bind(crypto.randomUUID(), alice.id, deleted, at - DAY, at - DAY),
      db
        .prepare(
          `INSERT INTO jobs (id, user_id, item_id, stage, target_id, status, attempts, created_at,
             updated_at, again_at, again, unrendered_at)
           VALUES (?, ?, ?, 'connect', 'waits-for-rendering', 'failed', 1, ?, ?, ?, 1, ?)`,
        )
        .bind(crypto.randomUUID(), alice.id, library.item, at - DAY, at - DAY, at - 1, at - DAY),
    ]);
    // Nothing but the deleted item's own thirty days, which retention wakes for.
    expect(await look()).toBeGreaterThan(at + 28 * DAY);
    // A stage on its way that waits for something of everyone's (an account that rests) is
    // looked at once a day while its member is away.
    await db
      .prepare(
        `INSERT INTO jobs (id, user_id, item_id, stage, target_id, status, attempts, created_at, updated_at)
         VALUES (?, ?, ?, 'connect', 'on-its-way', 'running', 0, ?, ?)`,
      )
      .bind(crypto.randomUUID(), alice.id, library.item, Date.now(), Date.now())
      .run();
    const day = (await look()) as number;
    expect(Math.round((day - Date.now()) / DAY)).toBe(1);
    await db.batch([
      db.prepare("UPDATE jobs SET status = 'done' WHERE user_id = ?").bind(alice.id),
      db.prepare("DELETE FROM jobs WHERE user_id = ? AND item_id = ?").bind(alice.id, deleted),
      db.prepare("DELETE FROM items WHERE user_id = ? AND id = ?").bind(alice.id, deleted),
    ]);
    // A card that will fade wakes it for that, whoever is away.
    await db
      .prepare("UPDATE cards SET state = 'seen', fades_at = ? WHERE user_id = ? AND id = ?")
      .bind(at + 3 * DAY, alice.id, library.card)
      .run();
    expect(await look()).toBe(at + 3 * DAY);
    await db.prepare("UPDATE cards SET state = 'dismissed' WHERE user_id = ?").bind(alice.id).run();
    await noAlarm();
  }, 120_000);

  it("lets go of what is past its period, and wakes for what will be, whoever is away", async () => {
    const at = Date.now();
    const db = own();
    await account("seen_at = ?", at - 31 * DAY);
    // A note deleted five weeks ago, and one deleted ten days ago.
    const note = (id: string, deleted: number) =>
      db
        .prepare(
          `INSERT INTO notes (id, user_id, item_id, target_type, target_id, body, created_at,
             updated_at, deleted_at)
           VALUES (?, ?, ?, 'item', ?, 'a note that was deleted', ?, ?, ?)`,
        )
        .bind(id, alice.id, library.item, library.item, deleted, deleted, deleted);
    const [old, recent] = [crypto.randomUUID(), crypto.randomUUID()];
    await db.batch([note(old, at - 35 * DAY), note(recent, at - 10 * DAY)]);
    const copy = await env.DB.prepare("SELECT COUNT(*) AS n FROM notes WHERE user_id = ?")
      .bind(alice.id)
      .first<{ n: number }>();
    const look = async () => {
      await runInDurableObject(store(), (_store, state) => state.storage.setAlarm(Date.now()));
      expect(await runDurableObjectAlarm(store())).toBe(true);
      await runs();
      queued.length = 0;
      return (await alarm()) as number;
    };
    // The look that takes something looks again soon, in case more waits.
    expect(await look()).toBeLessThanOrEqual(Date.now() + TICK_MS);
    const kept = await db
      .prepare("SELECT id FROM notes WHERE user_id = ? AND id IN (?, ?)")
      .bind(alice.id, old, recent)
      .all<{ id: string }>();
    expect(kept.results.map((row) => row.id)).toEqual([recent]);
    // Then it sleeps until the other note's thirty days are over, with nobody there.
    expect(await look()).toBe(at + 20 * DAY);
    // A look that cannot let go (the vectors are away) is made again tomorrow, and keeps the row.
    const stuck = crypto.randomUUID();
    await note(stuck, at - 40 * DAY).run();
    useStoreBindings(() => ({
      AI: testEnv.AI,
      INGEST: testEnv.INGEST,
      VECTORS: new Proxy(testEnv.VECTORS, {
        get(vectors, name) {
          if (name === "deleteByIds")
            return () => {
              throw new Error("the vectors are away");
            };
          const value = Reflect.get(vectors, name);
          return typeof value === "function" ? value.bind(vectors) : value;
        },
      }),
    }));
    const tomorrow = await look();
    useStoreBindings(() => ({ AI: testEnv.AI, VECTORS: testEnv.VECTORS, INGEST: testEnv.INGEST }));
    expect(Math.round((tomorrow - Date.now()) / DAY)).toBe(1);
    expect(tomorrow).toBeLessThan(at + 20 * DAY);
    expect(
      await db
        .prepare("SELECT 1 AS kept FROM notes WHERE user_id = ? AND id = ?")
        .bind(alice.id, stuck)
        .first(),
    ).toEqual({ kept: 1 });
    // With the vectors back it goes.
    expect(await look()).toBeLessThanOrEqual(Date.now() + TICK_MS);
    expect(await look()).toBe(at + 20 * DAY);
    // The database's copy of this library is not this step's to delete from.
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM notes WHERE user_id = ?")
        .bind(alice.id)
        .first<{ n: number }>(),
    ).toEqual(copy);
    await db.prepare("DELETE FROM notes WHERE user_id = ? AND id = ?").bind(alice.id, recent).run();
    await noAlarm();
  }, 120_000);

  it("knows of every kind of thing retention erases when its time is counted from", () => {
    expect(ERASABLE.filter((kind) => !ageColumn(kind)).map((kind) => kind.table)).toEqual([]);
  });

  it("sleeps when its member is away and nothing waits", async () => {
    const at = Date.now();
    await account("seen_at = ?", at - 31 * DAY);
    await own()
      .prepare("UPDATE encyclopedia_pending SET taken_at = ? WHERE user_id = ?")
      .bind(at, alice.id)
      .run();
    await runInDurableObject(store(), (_store, state) => state.storage.setAlarm(Date.now()));
    expect(await runDurableObjectAlarm(store())).toBe(true);
    await runs();
    await settleBackground();
    expect(asleep(await alarm(), at)).toBe(true);
    // Material that waits keeps it awake, member or no member.
    await mark(at);
    const set = (await alarm()) as number;
    expect(set).toBeGreaterThan(at);
    await runInDurableObject(store(), (_store, state) => state.storage.setAlarm(Date.now()));
    expect(await runDurableObjectAlarm(store())).toBe(true);
    // Not settled yet: it looks again when the mark has, sooner than the schedule's step.
    expect(await alarm()).toBe(at + SETTLE_MS);
    queued.length = 0;
  }, 120_000);

  it("asks again about a comment nobody answered, and closes it after three tries", async () => {
    faux.setResponses(Array.from({ length: 10 }, () => fauxAssistantMessage("Done.")));
    await account("seen_at = ?", Date.now() - 31 * DAY);
    const db = own();
    await db
      .prepare("UPDATE encyclopedia_pending SET taken_at = ? WHERE user_id = ?")
      .bind(Date.now(), alice.id)
      .run();
    const comment = await db
      .prepare("SELECT id FROM page_comments WHERE user_id = ? LIMIT 1")
      .bind(alice.id)
      .first<{ id: string }>();
    const id = comment?.id as string;
    const waits = (set: string, ...values: unknown[]) =>
      db
        .prepare(`UPDATE page_comments SET state = 'open', ${set} WHERE user_id = ? AND id = ?`)
        .bind(...values, alice.id, id)
        .run();
    const look = async () => {
      await runInDurableObject(store(), (_store, state) => state.storage.setAlarm(Date.now()));
      expect(await runDurableObjectAlarm(store())).toBe(true);
      return alarm();
    };
    const state = async () =>
      (
        await db
          .prepare("SELECT state FROM page_comments WHERE user_id = ? AND id = ?")
          .bind(alice.id, id)
          .first<{ state: string }>()
      )?.state;
    // The Librarian names every run it ever had: only the ones about a comment count here.
    const asked = async () => (await runs()).filter((kind) => kind === "comment").length;
    const before = await asked();
    // Tried a moment ago: the store looks again an hour after that, member or no member.
    const at = Date.now();
    await waits("tried_at = ?, tries = 1, rested_at = NULL", at);
    expect(await look()).toBe(at + 3600_000);
    expect(await asked()).toBe(before);
    // Held back by fair use since: a day.
    await waits("rested_at = ?", at + 1);
    expect(await look()).toBe(at + 1 + DAY);
    // The hour is over: the Librarian is asked, and a run that ends without an answer closes it.
    await waits("tried_at = ?, rested_at = NULL", at - 2 * 3600_000);
    await look();
    expect(await asked()).toBe(before + 1);
    expect(await state()).toBe("answered");
    // Asked three times and never answered: it is closed without a fourth.
    await waits("tried_at = ?, tries = 3", at - 2 * 3600_000);
    await look();
    expect(await asked()).toBe(before + 1);
    expect(await state()).toBe("answered");
    await noAlarm();
    queued.length = 0;
  }, 120_000);

  it("waits longer each time an away member's material is still not taken in", async () => {
    const settled = Date.now() - 2 * SETTLE_MS;
    await account("seen_at = ?", settled - 31 * DAY);
    const waits: (number | null)[] = [];
    for (let look = 0; look < 9; look++) {
      // The run that was asked to take the material in did not: the same marks wait.
      await own()
        .prepare(
          "UPDATE encyclopedia_pending SET taken_at = NULL, created_at = ? WHERE user_id = ?",
        )
        .bind(settled, alice.id)
        .run();
      await noAlarm();
      await runInDurableObject(store(), (_store, state) => state.storage.setAlarm(Date.now()));
      const at = Date.now();
      expect(await runDurableObjectAlarm(store())).toBe(true);
      const next = await alarm();
      waits.push(asleep(next, at) ? null : Math.round(((next as number) - at) / TICK_MS));
      if (asleep(next, at)) break;
    }
    expect(waits).toEqual([1, 2, 4, 8, 16, 32, 64, null]);
    // New material is another matter, and begins again; so does the member's own return.
    await runs();
    await own()
      .prepare("UPDATE encyclopedia_pending SET taken_at = NULL, created_at = ? WHERE user_id = ?")
      .bind(settled + 1, alice.id)
      .run();
    await runInDurableObject(store(), (_store, state) => state.storage.setAlarm(Date.now()));
    const at = Date.now();
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect(Math.round((((await alarm()) as number) - at) / TICK_MS)).toBe(1);
    // An alarm that is far off is brought nearer by the member's request.
    await runInDurableObject(store(), (_store, state) => state.storage.setAlarm(Date.now() + DAY));
    expect((await call("/shelves", { cookie: alice.cookie })).status).toBe(200);
    expect(await alarm()).toBeLessThanOrEqual(Date.now() + SETTLE_MS);
    await runs();
    await own()
      .prepare("UPDATE encyclopedia_pending SET taken_at = ? WHERE user_id = ?")
      .bind(Date.now(), alice.id)
      .run();
    await noAlarm();
    queued.length = 0;
  }, 120_000);

  it("starts nothing for an account that is closed", async () => {
    const at = Date.now();
    await account("paused_at = ?, seen_at = ?, librarian_review_at = NULL", at, at);
    const before = (await runs()).length;
    await runInDurableObject(store(), (_store, state) => state.storage.setAlarm(Date.now()));
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect((await runs()).length).toBe(before);
    // It wakes for nothing but what will be past its period, which goes whoever's it is.
    expect(asleep(await alarm(), at)).toBe(true);
    await account("paused_at = NULL");
  });

  it("is left alone by the schedule of the shared database, unless a person asks", async () => {
    const at = Date.now();
    await account("librarian_review_at = NULL, publicist_pitch_at = NULL, seen_at = ?", at);
    const asked: string[] = [];
    const runtime = {
      run: async (id: string, task: { kind: string }) => {
        if (id === alice.id) asked.push(task.kind);
        return { runId: "", status: "skipped" };
      },
    } as unknown as AgentRuntime;
    await librarianSchedule(testEnv, runtime, at, { limit: -1 });
    await publicistSchedule(testEnv, runtime, at);
    expect(asked).toEqual([]);
    // "Run now" in the portal reaches every account.
    await librarianSchedule(testEnv, runtime, at, { force: true });
    await publicistSchedule(testEnv, runtime, at, { force: true });
    expect(asked).toEqual(expect.arrayContaining(["review", "pitches"]));
    queued.length = 0;
  });

  it("waits longer after each look that fails, and then stops looking by itself", async () => {
    // The register is away: the store cannot learn whether its member is here.
    useStoreBindings(() => ({
      AI: testEnv.AI,
      VECTORS: testEnv.VECTORS,
      INGEST: testEnv.INGEST,
      DB: new Proxy(env.DB, {
        get(db, name) {
          if (name === "prepare")
            return () => {
              throw new Error("the register is away");
            };
          const value = Reflect.get(db, name);
          return typeof value === "function" ? value.bind(db) : value;
        },
      }),
    }));
    onTestFinished(() =>
      useStoreBindings(() => ({
        AI: testEnv.AI,
        VECTORS: testEnv.VECTORS,
        INGEST: testEnv.INGEST,
      })),
    );
    const said = events();
    const waits: (number | null)[] = [];
    for (let look = 0; look < 9; look++) {
      await runInDurableObject(store(), (_store, state) => state.storage.setAlarm(Date.now()));
      const at = Date.now();
      expect(await runDurableObjectAlarm(store())).toBe(true);
      const next = await alarm();
      waits.push(next === null ? null : Math.round((next - at) / TICK_MS));
      if (next === null) break;
    }
    // A quarter of an hour, doubled up to a day, and then none: a request or a mark wakes it.
    expect(waits).toEqual([1, 2, 4, 8, 16, 32, 64, null]);
    // Each failed look is an event the keeper can count, and so is the last: nobody looks now.
    expect(said()).toEqual([...Array(8).fill("store.failed register"), "store.asleep"]);
  });

  it("does its housekeeping when its schedule failed, and says which part did", async () => {
    const at = Date.now();
    await account("seen_at = ?", at);
    await own()
      .prepare("UPDATE cards SET state = 'new', fades_at = ? WHERE user_id = ?")
      .bind(at - 1, alice.id)
      .run();
    // What the register is asked for the schedule alone is refused.
    useStoreBindings(() => ({
      AI: testEnv.AI,
      VECTORS: testEnv.VECTORS,
      INGEST: testEnv.INGEST,
      DB: new Proxy(env.DB, {
        get(db, name) {
          if (name === "prepare")
            return (sql: string) => {
              if (/librarian_review_at/.test(sql)) throw new Error("words of https://a.test/page");
              return db.prepare(sql);
            };
          const value = Reflect.get(db, name);
          return typeof value === "function" ? value.bind(db) : value;
        },
      }),
    }));
    onTestFinished(() =>
      useStoreBindings(() => ({
        AI: testEnv.AI,
        VECTORS: testEnv.VECTORS,
        INGEST: testEnv.INGEST,
      })),
    );
    const said = events();
    await runInDurableObject(store(), (_store, state) => state.storage.setAlarm(Date.now()));
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect(said()).toEqual(["store.failed schedule"]);
    const waiting = await own()
      .prepare(
        "SELECT COUNT(*) AS n FROM cards WHERE user_id = ? AND state = 'new' AND fades_at < ?",
      )
      .bind(alice.id, at)
      .first("n");
    expect(waiting).toBe(0);
    // And it looks again at the schedule's next step.
    const next = (await alarm()) as number;
    expect(next).toBeGreaterThan(at);
    expect(next).toBeLessThanOrEqual(Date.now() + TICK_MS);
    await settleBackground();
    queued.length = 0;
  });

  it("looks now when a person asks for a step, wherever the member is", async () => {
    // A member of their own, so that the runs asked for here are the first of their kind.
    const bob = await createUser("Bob, whose store is asked to look now");
    const theirs = await seed(bob);
    await settleBackground();
    await moveToStore(bob.id);
    const at = Date.now();
    // Away for a month, and neither a review nor pitches due.
    await env.DB.prepare(
      "UPDATE users SET seen_at = ?, librarian_review_at = ?, publicist_pitch_at = ? WHERE id = ?",
    )
      .bind(at - 31 * DAY, at + DAY, at + DAY, bob.id)
      .run();
    const db = libraryOf(env, bob.id, "own");
    await db.batch([
      db
        .prepare(
          "UPDATE renditions SET generator = 'summarise@1', updated_at = 0 WHERE user_id = ?",
        )
        .bind(bob.id),
      db
        .prepare(
          "UPDATE sources SET next_check_at = ?, last_checked_at = NULL, failures = 0 WHERE user_id = ? AND id = ?",
        )
        .bind(at + 2 * DAY, bob.id, theirs.source),
      ...pendingStatements(db, bob.id, "item", theirs.item, "saved", at),
    ]);
    const stub = librarianOf(env, bob.id, "own");
    const kinds = async () => (await stub.runs()).map((run) => run.kind);
    const sent = () =>
      queued.filter((message) => (message as { userId?: string }).userId === bob.id);
    queued.length = 0;
    // The schedule's own step leaves the store alone: nothing is checked, nothing compiled.
    await runJob(testEnv, "periodicals", false);
    await runJob(testEnv, "encyclopedia", false);
    expect(sent()).toEqual([]);
    expect(await kinds()).not.toContain("compile");
    // "Run now" checks a subscription that is not due, for a member who is away.
    const checked = await runJob(testEnv, "periodicals", true);
    expect(checked.stores).toBeGreaterThanOrEqual(1);
    expect(sent()).toContainEqual({ stage: "check", userId: bob.id, sourceId: theirs.source });
    // And compiles what was marked a moment ago, before it has settled.
    await runJob(testEnv, "encyclopedia", true);
    expect(await kinds()).toContain("compile");
    // The Librarian's step reviews, looks on the web and reads, due or not, here or not.
    expect(await kinds()).not.toContain("insights");
    await runJob(testEnv, "librarian", true);
    expect(await kinds()).toEqual(expect.arrayContaining(["insights", "discover"]));
    // The Publicist's step asks for pitches that are not due (a run with nothing to pitch from
    // leaves no record, so the asking itself is heard).
    const heard: string[] = [];
    const hears = {
      run: async (_id: string, task: { kind: string }) => {
        heard.push(task.kind);
        return { runId: "", status: "skipped" };
      },
    } as unknown as AgentRuntime;
    const theirEnv = await memberEnv(testEnv, bob.id);
    await memberSchedule(theirEnv, bob.id, at, hears);
    expect(heard).not.toContain("pitches");
    await memberSchedule(theirEnv, bob.id, at, hears, "publicist");
    expect(heard).toContain("pitches");
    // And the summaries an older prompt wrote are written again.
    const old = () =>
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM renditions WHERE user_id = ? AND generator = 'summarise@1'",
        )
        .bind(bob.id)
        .first<number>("n");
    expect(await old()).toBeGreaterThan(0);
    await runJob(testEnv, "summaries", true);
    expect(await old()).toBe(0);
    // A press asks so many stores and no more, and says how many it left.
    const some = await askStores(testEnv, "bulletin", 1);
    expect(some.stores).toBeLessThanOrEqual(1);
    expect(some.storesLeft).toBeGreaterThanOrEqual(1);
    for (const run of await stub.runs()) await stub.settle(run.id);
    queued.length = 0;
    await runInDurableObject(storeOf(env, bob.id), (_store, state) => state.storage.deleteAlarm());
  }, 120_000);
});
