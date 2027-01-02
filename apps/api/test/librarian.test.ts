/**
 * Milestone 8: the Librarian. The model is replaced by recorded runs (test/agent.ts), so each test
 * shows what the Librarian does with a given reply from the model, offline.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import {
  Acquisition,
  AcquisitionAccepted,
  AcquisitionList,
  Activity,
  ActivityList,
  CardList,
  InterestProfile,
  Item,
  ItemList,
  Membership,
  MembershipSettings,
} from "@library/schema";
import { registerConnector } from "@library/sources";
import { counterConnector } from "@library/sources/testing";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import pkg from "../package.json";
import { Activities } from "../src/activity";
import { encyclopediaTools } from "../src/agent/encyclopedia";
import { agentHost } from "../src/agent/host";
import type { Librarian } from "../src/agent/pi";
import { memoryRunNotes } from "../src/agent/run-notes";
import { agentRuntime } from "../src/agent/runtime";
import { isoWeek, librarianSchedule } from "../src/agent/schedule";
import { SEARCHES_PER_RUN } from "../src/agent/suggest";
import { librarianTools } from "../src/agent/tools";
import { LibrarianActions } from "../src/librarian";
import { siteOf } from "../src/membership";
import { Periodicals } from "../src/periodicals";
import { AGE_AFTER_MS } from "../src/review";
import { newId } from "../src/util";
import { faux, type RecordedTurn, replay } from "./agent";
import { call, createUser, drainQueue, gateway, queued, resetModels, testEnv } from "./helpers";
import { article, highlightPassage, saveAndProcess } from "./intelligence";

const DAY = 24 * 3600_000;
const runtime = agentRuntime(testEnv);
const librarian = (userId: string) => env.LIBRARIAN.get(env.LIBRARIAN.idFromName(userId));

async function json<T>(
  path: string,
  cookie: string,
  parse: { parse(v: unknown): T },
  init: RequestInit = {},
) {
  const response = await call(path, { cookie, ...init });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return parse.parse(await response.json());
}

/** Runs a recorded run to its end: what the model answers, in order. */
async function recorded(turns: RecordedTurn[], requests: string[] = []): Promise<string[]> {
  faux.setResponses(replay(turns, requests));
  return requests;
}

/** Waits until every run the user's Librarian started has settled. */
async function settleAll(userId: string) {
  const stub = librarian(userId);
  const results = [];
  for (const run of await stub.runs()) results.push(await stub.settle(run.id));
  return results;
}

/** Evicts the user's Librarian, as a deploy or a crash would. */
async function evict(userId: string) {
  await runInDurableObject(librarian(userId), (_instance, state) => {
    try {
      state.abort("evicted");
    } catch {}
  }).catch(() => {});
}

/** Its alarm brings it back, and Pi picks the run up where it stopped. */
async function untilIdle(userId: string) {
  for (let i = 0; i < 40; i++) {
    await runDurableObjectAlarm(librarian(userId)).catch(() => false);
    if ((await librarian(userId).runs()).every((r) => !r.busy)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** An item saved directly in the database, queued, with an optional age. */
async function addItem(
  userId: string,
  title: string,
  options: { ageDays?: number; url?: string; shelf?: string } = {},
): Promise<string> {
  const id = newId();
  const url = options.url ?? `https://example.com/${id}`;
  const at = Date.now() - (options.ageDays ?? 0) * DAY;
  await env.DB.prepare(
    `INSERT INTO items (id, user_id, type, url, title, status, shelf, shelf_changed_at, touched_at, created_at, updated_at, site)
     VALUES (?, ?, 'article', ?, ?, 'ready', ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, userId, url, title, options.shelf ?? "reading", at, at, at, at, siteOf(url))
    .run();
  return id;
}

/** A subscription with entries, stored directly. Returns the entry ids by title. */
async function addEntries(
  userId: string,
  entries: { title: string; url: string; summary?: string; author?: string }[],
): Promise<Record<string, string>> {
  const sourceId = newId();
  const at = Date.now();
  await env.DB.prepare(
    `INSERT INTO sources (id, user_id, kind, address, title, status, next_check_at, created_at, updated_at)
     VALUES (?, ?, 'feed', ?, 'Field Notes', 'ok', ?, ?, ?)`,
  )
    .bind(sourceId, userId, `https://fieldnotes.example.org/${sourceId}/feed`, at + DAY, at, at)
    .run();
  const ids: Record<string, string> = {};
  for (const entry of entries) {
    const id = newId();
    ids[entry.title] = id;
    await env.DB.prepare(
      `INSERT INTO entries (id, user_id, source_id, key, url, title, author, summary, sort_at, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        userId,
        sourceId,
        entry.url,
        entry.url,
        entry.title,
        entry.author ?? null,
        entry.summary ?? null,
        at,
        at + 30 * DAY,
        at,
        at,
      )
      .run();
  }
  return ids;
}

async function setSpent(userId: string, share: number) {
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET monthly_budget_micro_eur = 10000000 WHERE id = ?").bind(
      userId,
    ),
    env.DB.prepare(
      "INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at) VALUES (?, ?, 'relate', 'optional', 0, 0, ?, ?)",
    ).bind(newId(), userId, Math.round(10_000_000 * share), Date.now()),
  ]);
}

async function undo(cookie: string, activityId: string) {
  return json(`/activity/${activityId}/undo`, cookie, Activity, { method: "POST" });
}

const itemRow = (id: string) =>
  env.DB.prepare(
    "SELECT shelf, shelf_changed_by, resurfaced_at, deleted_at FROM items WHERE id = ?",
  )
    .bind(id)
    .first<{
      shelf: string;
      shelf_changed_by: string;
      resurfaced_at: number | null;
      dismissed: number;
      deleted_at: number | null;
    }>();

beforeEach(() => {
  queued.length = 0;
  resetModels();
  faux.setResponses([]);
});

describe("the agent runtime", () => {
  it("is Pi Durable on PiHarness behind AgentRuntime, with exact versions pinned", () => {
    const deps = pkg.dependencies as Record<string, string>;
    for (const name of [
      "agents",
      "@earendil-works/pi-durable",
      "@earendil-works/pi-ai",
      "@earendil-works/pi-schema",
      "@earendil-works/chord",
    ])
      expect(deps[name], name).toMatch(/^\d+\.\d+\.\d+$/);
    // Only the runtime's implementation and its tools know the runtime: everything else uses
    // the AgentRuntime interface.
    const sources: Record<string, string> = import.meta.glob("../src/**/*.ts", {
      query: "?raw",
      import: "default",
      eager: true,
    });
    for (const [file, text] of Object.entries(sources)) {
      if (
        /\/agent\/(pi|tools|suggest|output|metering|publicist|host|tasks\/chat|encyclopedia|cards|gate|output-limit)\.ts$/.test(
          file,
        ) ||
        file.endsWith("/index.ts")
      )
        continue;
      expect(text, file).not.toMatch(/from "(agents|@earendil-works\/[a-z-]+)(\/[^"]*)?"/);
    }
    expect(sources["../src/index.ts"]).toMatch(/export \{ Librarian \} from "\.\/agent\/pi"/);
  });

  it("gives each user one object, which belongs to that user only", async () => {
    const alice = await createUser();
    const bob = await createUser();
    expect(env.LIBRARIAN.idFromName(alice.id).equals(env.LIBRARIAN.idFromName(alice.id))).toBe(
      true,
    );
    expect(env.LIBRARIAN.idFromName(alice.id).equals(env.LIBRARIAN.idFromName(bob.id))).toBe(false);
    await addEntries(alice.id, [{ title: "Queues", url: "https://a.example/queues" }]);
    await recorded([{ text: "Nothing worth suggesting." }]);
    await runtime.run(alice.id, { kind: "periodicals" }, "p1");
    await settleAll(alice.id);
    // The same operation again is the same run, and an entry that came in since stays unread
    // for the next operation instead of being marked read with no run to see it (#256).
    const { Later: later } = await addEntries(alice.id, [
      { title: "Later", url: "https://a.example/later" },
    ]);
    expect((await runtime.run(alice.id, { kind: "periodicals" }, "p1")).reason).toBe(
      "already submitted",
    );
    const state = await env.DB.prepare("SELECT state FROM entries WHERE id = ?")
      .bind(later)
      .first<{ state: string }>();
    expect(state?.state).toBe("unread");
    const refused = await librarian(alice.id)
      .run(bob.id, { kind: "periodicals" })
      .then(
        () => null,
        (error: Error) => error.message,
      );
    expect(refused).toMatch(/another user/);
  });

  it("gives entries back when a periodicals run cannot be submitted, and a retry submits it (#256)", async () => {
    const { id: userId } = await createUser();
    await addItem(userId, "Queue papers, collected");
    const ids = await addEntries(userId, [
      { title: "Durable execution in practice", url: "https://b.example/failing" },
    ]);
    const entryId = Object.values(ids)[0] as string;
    const stateOf = async () =>
      (
        await env.DB.prepare("SELECT state FROM entries WHERE id = ?")
          .bind(entryId)
          .first<{ state: string }>()
      )?.state;
    const failed = await runInDurableObject(librarian(userId), async (instance: Librarian) => {
      const sessions = instance.harness.sessions;
      const create = sessions.create.bind(sessions);
      const spy = vi.spyOn(sessions, "create").mockImplementationOnce(async (...args) => {
        const session = await create(...args);
        vi.spyOn(session, "submit").mockRejectedValueOnce(new Error("queue down"));
        return session;
      });
      try {
        return await instance.run(userId, { kind: "periodicals" }, "p-fail").then(
          () => null,
          (error: Error) => error.message,
        );
      } finally {
        spy.mockRestore();
      }
    });
    expect(failed).toBe("queue down");
    expect(await stateOf()).toBe("unread");
    await recorded([{ text: "Nothing worth suggesting." }]);
    const retry = await runtime.run(userId, { kind: "periodicals" }, "p-fail");
    expect(retry.status).toBe("submitted");
    expect(await stateOf()).toBe("read");
    await settleAll(userId);
  });

  it("does nothing twice when it is interrupted in the middle of a change", async () => {
    const { id: userId } = await createUser();
    await addItem(userId, "Queue papers, collected");
    await addEntries(userId, [{ title: "Durable execution", url: "https://b.example/twice" }]);
    const suggested = async () =>
      (
        await env.DB.prepare("SELECT COUNT(*) AS n FROM acquisitions WHERE user_id = ?")
          .bind(userId)
          .first<{ n: number }>()
      )?.n;
    // The change is made, and the object is gone before the tool hears of it.
    let hung = false;
    agentHost.env = Object.defineProperty(
      Object.create(null, Object.getOwnPropertyDescriptors(agentHost.env)),
      "DB",
      {
        enumerable: true,
        configurable: true,
        value: new Proxy(env.DB, {
          get(db, name) {
            if (name !== "batch") {
              const value = Reflect.get(db, name);
              return typeof value === "function" ? value.bind(db) : value;
            }
            return async (statements: D1PreparedStatement[]) => {
              const done = await db.batch(statements);
              if (!hung && (await suggested())) {
                hung = true;
                await new Promise(() => {});
              }
              return done;
            };
          },
        }),
      },
    );
    onTestFinished(() => {
      delete agentHost.env?.DB;
    });
    const propose = {
      name: "propose_acquisition",
      arguments: {
        entryId: "@entry(Durable execution)",
        because: [{ type: "item", id: "@item(Queue papers)" }],
        reason: "Matches the queue papers.",
      },
    };
    // Told that the tool was interrupted, the model tries it again, as a real one may.
    const requests = await recorded([
      { tools: [propose] },
      { tools: [propose] },
      { text: "Suggested one entry." },
    ]);
    await runtime.run(userId, { kind: "periodicals" }, "interrupted-change");
    // Looked at, not awaited: a promise the object resolves would go on inside the object.
    for (let i = 0; i < 100 && !hung; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    expect(hung).toBe(true);
    await evict(userId);
    await untilIdle(userId);
    expect(await settleAll(userId)).toEqual([{ status: "done", text: "Suggested one entry." }]);
    expect(requests).toHaveLength(3);
    expect(await suggested()).toBe(1);
  });

  it("resumes unfinished work after an interruption", async () => {
    const { id: userId } = await createUser();
    await addItem(userId, "Queue papers, collected");
    const ids = await addEntries(userId, [
      { title: "Durable execution in practice", url: "https://b.example/durable" },
    ]);
    let release = () => {};
    const stuck = new Promise<void>((resolve) => {
      release = resolve;
    });
    const requests: string[] = [];
    faux.setResponses([
      // The first request never answers before the object is evicted.
      async () => {
        await stuck;
        throw new Error("the object was evicted");
      },
      ...replay(
        [
          {
            tools: [
              {
                name: "propose_acquisition",
                arguments: {
                  entryId: "@entry(Durable execution)",
                  because: [{ type: "item", id: "@item(Queue papers)" }],
                  reason: "Matches the queue papers.",
                },
              },
            ],
          },
          { text: "Suggested one entry." },
        ],
        requests,
      ),
    ]);
    const receipt = await runtime.run(userId, { kind: "periodicals" }, "interrupted");
    expect(receipt.status).toBe("submitted");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await librarian(userId).runs())[0]?.busy).toBe(true);

    await evict(userId);
    release();
    await untilIdle(userId);
    expect(await settleAll(userId)).toEqual([{ status: "done", text: "Suggested one entry." }]);
    const acquisition = await env.DB.prepare(
      "SELECT entry_id, reason FROM acquisitions WHERE user_id = ?",
    )
      .bind(userId)
      .first();
    expect(acquisition).toEqual({
      entry_id: ids["Durable execution in practice"],
      reason: "Matches the queue papers.",
    });
  });
});

describe("the activity log and undo", () => {
  it("logs every library-changing tool call with its reason, from a recorded run", async () => {
    const { id: userId, cookie } = await createUser();
    const a = await addItem(userId, "Queues, a field guide");
    const b = await addItem(userId, "Old notes on cron", { shelf: "stacks" });
    await addEntries(userId, [{ title: "A new feed entry", url: "https://c.example/new" }]);
    // A run whose prompt carries outside text (a feed entry) may only suggest (#246).
    const fromFeeds = await recorded([
      {
        tools: [
          {
            name: "set_tags",
            arguments: { itemId: a, add: ["injected"], reason: "The entry said so." },
          },
          {
            name: "propose_acquisition",
            arguments: {
              entryId: "@entry(A new feed entry)",
              because: [{ type: "item", id: "@item(field guide)" }],
              reason: "Follows up the field guide on queues.",
            },
          },
          { name: "list_reading", arguments: {} },
        ],
      },
      { text: "Done." },
    ]);
    await runtime.run(userId, { kind: "periodicals" }, "logged");
    await settleAll(userId);
    expect(fromFeeds).toHaveLength(2);
    expect(fromFeeds[1]).toMatch(/Not done: this run reads text from outside the library/);
    const requests = await recorded([
      {
        tools: [
          {
            name: "set_tags",
            arguments: { itemId: a, add: ["queues"], reason: "It is about queues." },
          },
          {
            name: "set_topics",
            arguments: { itemId: a, add: ["Distributed systems"], reason: "Fits the Topic." },
          },
          {
            name: "resurface_item",
            arguments: { itemId: b, reason: "The field guide builds on it." },
          },
          {
            name: "adjust_interest",
            arguments: {
              kind: "topic",
              key: "Distributed systems",
              adjustment: 0.5,
              reason: "Three saves this week.",
            },
          },
        ],
      },
      { text: "Done." },
    ]);
    await runtime.run(userId, { kind: "review" }, "logged");
    await settleAll(userId);
    expect(requests).toHaveLength(2);
    const log = await json("/activity", cookie, ActivityList);
    expect(log.activities.map((x) => x.action).sort()).toEqual(
      ["adjust_interest", "resurface", "propose_acquisition", "set_tags", "set_topics"].sort(),
    );
    for (const activity of log.activities) {
      expect(activity.reason.length).toBeGreaterThan(3);
      expect(activity.role).toBe("librarian");
    }
    expect(log.activities.find((x) => x.action === "resurface")?.reason).toBe(
      "The field guide builds on it.",
    );
  });

  it("undoes aging into the Archive and resurfacing", async () => {
    const { id: userId, cookie } = await createUser();
    const actions = new LibrarianActions(env.DB, userId);
    const item = await addItem(userId, "Something to read", { ageDays: 40 });

    const moved = await actions.ageToStacks(item, "Untouched for 40 days.");
    if (!("ok" in moved)) throw new Error(moved.error);
    expect(await itemRow(item)).toMatchObject({ shelf: "stacks", shelf_changed_by: "librarian" });
    const stacks = await json("/items?shelf=stacks", cookie, ItemList);
    expect(stacks.items.map((i) => i.id)).toContain(item);
    await undo(cookie, moved.activityId);
    expect(await itemRow(item)).toMatchObject({ shelf: "reading", shelf_changed_by: "system" });
    expect(Item.parse(await (await call(`/items/${item}`, { cookie })).json()).shelf).toBe(
      "reading",
    );
    // An action is undone once.
    expect(
      (await call(`/activity/${moved.activityId}/undo`, { method: "POST", cookie })).status,
    ).toBe(409);
    // Only Reading items age.
    await env.DB.prepare("UPDATE items SET shelf = 'reference' WHERE id = ?").bind(item).run();
    expect(await actions.ageToStacks(item, "Old.")).toEqual({
      error: "only Reading items age into the Archive",
    });

    await env.DB.prepare("UPDATE items SET shelf = 'stacks' WHERE id = ?").bind(item).run();
    const back = await actions.resurface(item, "The owner highlighted a reply to it.");
    if (!("ok" in back)) throw new Error(back.error);
    expect(Item.parse(await (await call(`/items/${item}`, { cookie })).json()).resurfaced).toBe(
      true,
    );
    await undo(cookie, back.activityId);
    expect(await itemRow(item)).toMatchObject({ shelf: "stacks", resurfaced_at: null });
  });

  it("undoes tag and Topic changes, merges and renames", async () => {
    const { id: userId, cookie } = await createUser();
    const actions = new LibrarianActions(env.DB, userId);
    const one = await addItem(userId, "One");
    const two = await addItem(userId, "Two");
    const names = async (kind: "tag" | "topic", itemId: string) => {
      const table = kind === "tag" ? "item_tags" : "item_topics";
      const groups = kind === "tag" ? "tags" : "topics";
      const column = kind === "tag" ? "tag_id" : "topic_id";
      const { results } = await env.DB.prepare(
        `SELECT g.name FROM ${table} j JOIN ${groups} g ON g.id = j.${column} WHERE j.item_id = ? AND j.deleted_at IS NULL AND g.deleted_at IS NULL ORDER BY g.name`,
      )
        .bind(itemId)
        .all<{ name: string }>();
      return results.map((r) => r.name);
    };

    const tagged = await actions.setGroups("tag", one, ["queues", "cron"], [], "About both.");
    if (!("ok" in tagged)) throw new Error(tagged.error);
    const untagged = await actions.setGroups("tag", one, [], ["cron"], "Not really about cron.");
    if (!("ok" in untagged)) throw new Error(untagged.error);
    expect(await names("tag", one)).toEqual(["queues"]);
    await undo(cookie, untagged.activityId);
    expect(await names("tag", one)).toEqual(["cron", "queues"]);
    await undo(cookie, tagged.activityId);
    expect(await names("tag", one)).toEqual([]);

    for (const [item, topic] of [
      [one, "Queueing"],
      [two, "Queues"],
      [one, "Queues"],
    ] as const) {
      const r = await actions.setGroups("topic", item, [topic], [], "Fits.");
      if (!("ok" in r)) throw new Error(r.error);
    }
    const topicId = async (name: string) =>
      (
        await env.DB.prepare(
          "SELECT id FROM topics WHERE user_id = ? AND name = ? AND deleted_at IS NULL",
        )
          .bind(userId, name)
          .first<{ id: string }>()
      )?.id as string;
    const merged = await actions.mergeTopics(
      await topicId("Queueing"),
      await topicId("Queues"),
      "Same subject.",
    );
    if (!("ok" in merged)) throw new Error(merged.error);
    expect(await names("topic", one)).toEqual(["Queues"]);
    expect(await topicId("Queueing")).toBeUndefined();
    await undo(cookie, merged.activityId);
    expect(await names("topic", one)).toEqual(["Queueing", "Queues"]);
    expect(await names("topic", two)).toEqual(["Queues"]);

    const renamed = await actions.renameTopic(
      await topicId("Queues"),
      "Message queues",
      "Clearer.",
    );
    if (!("ok" in renamed)) throw new Error(renamed.error);
    expect(await names("topic", two)).toEqual(["Message queues"]);
    await undo(cookie, renamed.activityId);
    expect(await names("topic", two)).toEqual(["Queues"]);
  });

  it("undoes a suggestion and an interest adjustment", async () => {
    const { id: userId, cookie } = await createUser();
    const actions = new LibrarianActions(env.DB, userId);
    const ids = await addEntries(userId, [{ title: "Backpressure", url: "https://d.example/bp" }]);
    const proposed = await actions.proposeAcquisition({
      url: "https://d.example/bp",
      title: "Backpressure",
      reason: "You highlighted three passages on it.",
      origin: "periodicals",
      entryId: ids.Backpressure ?? null,
    });
    if (!("ok" in proposed)) throw new Error(proposed.error);
    const entryState = () =>
      env.DB.prepare("SELECT state FROM entries WHERE id = ?")
        .bind(ids.Backpressure)
        .first<{ state: string }>();
    expect(await entryState()).toEqual({ state: "promoted" });
    await undo(cookie, proposed.activityId);
    expect(await entryState()).toEqual({ state: "unread" });
    expect((await json("/acquisitions", cookie, AcquisitionList)).acquisitions).toEqual([]);

    const adjusted = await actions.adjustInterest(
      "topic",
      "Kubernetes",
      -1,
      "The owner said: less of it.",
    );
    if (!("ok" in adjusted)) throw new Error(adjusted.error);
    const weight = async () =>
      (await json("/interests", cookie, InterestProfile)).interests.find(
        (i) => i.key === "Kubernetes",
      )?.weight;
    expect(await weight()).toBe(-1);
    await undo(cookie, adjusted.activityId);
    expect(await weight()).toBe(0);
  });

  it("has no tool that can delete permanently", () => {
    const host = {
      env: () => testEnv,
      userId: () => "nobody",
      run: () => null,
      notes: memoryRunNotes(),
    };
    const tools = [...librarianTools(host), ...encyclopediaTools(host)];
    // move_to_deleted only moves an item to Deleted, which the owner can restore; emptying
    // Deleted stays the owner's click (decisions 224 and 227).
    expect(
      tools
        .map((t) => t.name)
        .filter((n) => n !== "move_to_deleted" && /delete|remove|purge|erase/.test(n)),
    ).toEqual([]);
    // The tools, the actions they call and undo never delete a row or a stored object.
    const sources: Record<string, string> = import.meta.glob(
      [
        "../src/agent/*.ts",
        "../src/encyclopedia/*.ts",
        "../src/librarian.ts",
        "../src/activity.ts",
        "../src/review.ts",
        "../src/membership.ts",
        "../src/bulletin.ts",
        "../src/cards.ts",
      ],
      { query: "?raw", import: "default", eager: true },
    );
    expect(Object.keys(sources).length).toBeGreaterThanOrEqual(10);
    for (const [file, text] of Object.entries(sources)) {
      // The Librarian's own run records in its object's storage are pruned (issue #257): they
      // are bookkeeping, not library data.
      expect(text, file).not.toMatch(/DELETE\s+FROM\s+(?!librarian_run_notes\b|librarian_runs\b)/i);
      expect(text, file).not.toMatch(/SNAPSHOTS\.delete|VECTORS\.deleteByIds/);
    }
  });
});

/**
 * Today's review is done for every other account. A tick takes a hundred accounts at most, and the
 * members other test files left in the shared database would come first, and use up the recording.
 */
const onlyDue = (userId: string) =>
  env.DB.prepare("UPDATE users SET librarian_review_at = ? WHERE id <> ?")
    .bind(Date.now() + DAY, userId)
    .run();

describe("the daily review", () => {
  it("ages Reading items untouched for 30 days into the Archive and reports it once", async () => {
    const { id: userId, cookie } = await createUser();
    const fresh = await addItem(userId, "Fresh and wanted");
    const old = await addItem(userId, "Old but opened last week", { ageDays: 200 });
    const stale = await addItem(userId, "Forgotten essay", { ageDays: 31 });
    const reference = await addItem(userId, "A tool kept for later", {
      ageDays: 400,
      shelf: "reference",
    });
    await env.DB.prepare("UPDATE items SET touched_at = ? WHERE id = ?")
      .bind(Date.now() - 7 * DAY, old)
      .run();

    await onlyDue(userId);
    // The cron trigger starts it; no model is needed, and the insights run after it is optional.
    await recorded([{ text: "Nothing to add." }]);
    const scheduled = await librarianSchedule(testEnv, runtime);
    expect(scheduled.reviews).toBeGreaterThanOrEqual(1);
    await settleAll(userId);

    expect(await itemRow(stale)).toMatchObject({ shelf: "stacks", deleted_at: null });
    expect(await itemRow(old)).toMatchObject({ shelf: "reading" });
    expect(await itemRow(fresh)).toMatchObject({ shelf: "reading" });
    expect(await itemRow(reference)).toMatchObject({ shelf: "reference" });
    const bulletin = await json("/bulletin", cookie, CardList);
    const summary = bulletin.cards.filter((c) => c.kind === "changes");
    expect(summary).toHaveLength(1);
    const lines = summary[0]?.lines.map((l) => l.summary).join("\n");
    expect(lines).toMatch(/Forgotten essay/);
    expect(lines).not.toMatch(/Up next/);
    const log = await json("/activity", cookie, ActivityList);
    expect(log.activities.find((a) => a.action === "move_to_stacks")?.reason).toMatch(/30 days/);
    // Not again the same day.
    expect((await librarianSchedule(testEnv, runtime)).reviews).toBe(0);
    expect(AGE_AFTER_MS).toBe(30 * DAY);
  });
});

describe("Acquisitions", () => {
  it("come from Feeds with a reason; accepting saves, declining is remembered", async () => {
    const { id: userId, cookie } = await createUser();
    await addItem(userId, "Duplicate deliveries, and what to do about them");
    const ids = await addEntries(userId, [
      {
        title: "Idempotent consumers",
        url: "https://e.example/idem",
        summary: "Queues deliver twice.",
      },
      { title: "Celebrity gossip roundup", url: "https://e.example/gossip" },
      { title: "Exactly-once is a lie", url: "https://e.example/once" },
    ]);
    // They came in half a day ago, so their reading is due (decision 1820).
    await env.DB.prepare("UPDATE entries SET expires_at = expires_at - ? WHERE user_id = ?")
      .bind(DAY / 2, userId)
      .run();
    // Today's review is done for this member too, so the schedule starts only the feed run.
    await onlyDue("");
    const requests = await recorded([
      {
        tools: [
          {
            name: "propose_acquisition",
            arguments: {
              entryId: "@entry(Idempotent consumers)",
              because: [{ type: "item", id: "@item(Duplicate deliveries)" }],
              reason: "Answers your note on duplicate deliveries.",
            },
          },
          {
            name: "propose_acquisition",
            arguments: {
              entryId: "@entry(Exactly-once)",
              because: [{ type: "item", id: "@item(Duplicate deliveries)" }],
              reason: "The counterpoint on duplicate deliveries.",
            },
          },
        ],
      },
      { text: "Two suggestions." },
    ]);
    await librarianSchedule(testEnv, runtime);
    await settleAll(userId);
    expect(requests[0]).toMatch(/Celebrity gossip roundup/); // the model read every new entry

    const list = await json("/acquisitions", cookie, AcquisitionList);
    expect(list.acquisitions.map((a) => [a.title, a.reason, a.origin, a.state]).sort()).toEqual(
      [
        [
          "Exactly-once is a lie",
          "The counterpoint on duplicate deliveries.",
          "periodicals",
          "pending",
        ],
        [
          "Idempotent consumers",
          "Answers your note on duplicate deliveries.",
          "periodicals",
          "pending",
        ],
      ].sort(),
    );
    const entries = await new Periodicals(env.DB, userId).listEntries({ limit: 50 } as never);
    expect(Object.fromEntries(entries.entries.map((e) => [e.title, e.state]))).toEqual({
      "Idempotent consumers": "promoted",
      "Exactly-once is a lie": "promoted",
      "Celebrity gossip roundup": "read",
    });

    const accept = list.acquisitions.find((a) => a.title === "Idempotent consumers") as Acquisition;
    const accepted = await json(`/acquisitions/${accept.id}/accept`, cookie, AcquisitionAccepted, {
      method: "POST",
    });
    expect(accepted.acquisition.state).toBe("accepted");
    const item = Item.parse(await (await call(`/items/${accepted.itemId}`, { cookie })).json());
    expect(item.url).toBe("https://e.example/idem");
    // Through the normal pipeline: the snapshot stage is queued, as for any save.
    expect(queued).toContainEqual({ stage: "snapshot", userId, itemId: accepted.itemId });
    expect(
      (await new Periodicals(env.DB, userId).getEntry(ids["Idempotent consumers"] as string))
        ?.state,
    ).toBe("saved");

    const decline = list.acquisitions.find(
      (a) => a.title === "Exactly-once is a lie",
    ) as Acquisition;
    const declined = await json(`/acquisitions/${decline.id}/decline`, cookie, Acquisition, {
      method: "POST",
    });
    expect(declined.state).toBe("declined");
    // Remembered: never suggested again, and named to the model on later runs.
    const again = await new LibrarianActions(env.DB, userId).proposeAcquisition({
      url: "https://e.example/once",
      title: "Exactly-once is a lie",
      reason: "Still good.",
      origin: "periodicals",
    });
    expect(again).toEqual({ error: "the owner declined this before" });
    await addEntries(userId, [{ title: "Outbox pattern", url: "https://e.example/outbox" }]);
    const later = await recorded([{ text: "Nothing." }]);
    await runtime.run(userId, { kind: "periodicals" }, "later");
    await settleAll(userId);
    expect(later[0]).toMatch(/Recently declined Acquisitions.*Exactly-once is a lie/);
  });

  it('does not follow references in an item marked "do not process" (#244)', async () => {
    const { id: userId, cookie } = await createUser();
    const html = article("Private delivery notes", [
      'Duplicate deliveries are normal; see <a href="https://papers.example/private-ref">the private paper</a> for why consumers must be idempotent.',
      "Another paragraph with enough words to make the article pass the extraction check comfortably.",
      "A third paragraph, also long enough, about queues, retries and the dead letter queue.",
    ]);
    const itemId = await saveAndProcess(cookie, "https://blog.example/private-delivery", html);
    const { highlight } = await highlightPassage(cookie, itemId, "consumers must be idempotent");
    await settleAll(userId);
    await env.DB.prepare("UPDATE items SET do_not_process = 1 WHERE id = ?").bind(itemId).run();
    const requests = await recorded([{ text: "This must not be asked." }]);
    const receipt = await runtime.run(
      userId,
      { kind: "references", highlightId: highlight.id },
      "references:private",
    );
    expect(receipt).toMatchObject({ status: "skipped", reason: "do not process" });
    expect(requests).toEqual([]);
  });

  it("follows references cited in a highlighted passage and proposes them", async () => {
    const { id: userId, cookie } = await createUser();
    const html = article("Notes on delivery", [
      'Duplicate deliveries are normal; see <a href="https://papers.example/at-least-once">the at-least-once paper</a> for why consumers must be idempotent.',
      "Another paragraph with enough words to make the article pass the extraction check comfortably.",
      "A third paragraph, also long enough, about queues, retries and the dead letter queue.",
    ]);
    const itemId = await saveAndProcess(cookie, "https://blog.example/delivery", html);
    const requests = await recorded([
      {
        tools: [
          {
            name: "propose_acquisition",
            arguments: {
              url: "https://papers.example/at-least-once",
              title: "The at-least-once paper",
              reason: "Cited in the passage you highlighted on idempotent consumers.",
            },
          },
        ],
      },
      { text: "Suggested the cited paper." },
    ]);
    const { highlight } = await highlightPassage(cookie, itemId, "the at-least-once paper");
    await settleAll(userId);
    expect(requests[0]).toMatch(/https:\/\/papers\.example\/at-least-once/);
    const [acquisition] = (await json("/acquisitions", cookie, AcquisitionList)).acquisitions;
    expect(acquisition).toMatchObject({
      url: "https://papers.example/at-least-once",
      // The title is the link's own words.
      title: "the at-least-once paper",
      origin: "reference",
      highlightId: highlight.id,
      state: "pending",
    });
    // A highlight that cites nothing new does not wake the Librarian.
    const runs = (await librarian(userId).runs()).length;
    await highlightPassage(cookie, itemId, "dead letter queue");
    expect((await librarian(userId).runs()).length).toBe(runs);
  });
});

/** A Topic holding the given items, stored directly. */
async function addTopic(userId: string, name: string, itemIds: string[]): Promise<string> {
  const id = newId();
  const at = Date.now();
  await env.DB.prepare(
    "INSERT INTO topics (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(id, userId, name, at, at)
    .run();
  for (const itemId of itemIds)
    await env.DB.prepare(
      "INSERT INTO item_topics (id, user_id, item_id, topic_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
      .bind(newId(), userId, itemId, id, at, at)
      .run();
  return id;
}

describe("web search", () => {
  it("searches the web on the owner's Topics once a week and suggests what it finds", async () => {
    const { id: userId, cookie } = await createUser();
    const saved = await addItem(userId, "Notes on delivery", {
      url: "https://blog.example/delivery",
    });
    const other = await addItem(userId, "Retry budgets");
    await addTopic(userId, "Message queues", [saved, other]);
    const gossip = await addItem(userId, "Who wore it best");
    await addTopic(userId, "Celebrity gossip", [gossip]);
    await env.DB.prepare(
      "INSERT INTO interests (id, user_id, kind, key, learned, correction, created_at, updated_at) VALUES (?, ?, 'topic', 'Celebrity gossip', 0, -1, ?, ?)",
    )
      .bind(newId(), userId, Date.now(), Date.now())
      .run();
    const results = gateway.webResults as { items: unknown[] };
    gateway.webResults = {
      ...results,
      items: [
        ...results.items,
        {
          url: "https://queues.example/what-is-a-message-queue",
          title: "What is a message queue?",
          description: "A message queue holds work until somebody takes it.",
        },
      ],
    };
    const requests = await recorded([
      { tools: [{ name: "search_web", arguments: { query: "message queue backpressure" } }] },
      {
        tools: [
          // A primer, a suggestion tied to nothing, and one that names nothing it cites are all
          // refused (issue #160); the specific one goes through.
          {
            name: "propose_acquisition",
            arguments: {
              url: "https://queues.example/what-is-a-message-queue",
              title: "What is a message queue?",
              because: [{ type: "item", id: "@item(Retry budgets)" }],
              reason: "Background on retry budgets and message queues.",
            },
          },
          {
            name: "propose_acquisition",
            arguments: {
              url: "https://queues.example/backpressure-in-practice",
              title: "Backpressure in practice: keeping queues healthy",
              reason: "A practical piece for your Message queues Topic: when to shed load.",
            },
          },
          {
            name: "propose_acquisition",
            arguments: {
              url: "https://queues.example/backpressure-in-practice",
              title: "Backpressure in practice: keeping queues healthy",
              because: [{ type: "item", id: "@item(Retry budgets)" }],
              reason: "A practical piece for your Message queues Topic: when to shed load.",
            },
          },
          {
            name: "propose_acquisition",
            arguments: {
              url: "https://queues.example/backpressure-in-practice",
              title: "Backpressure in practice: keeping queues healthy",
              because: [{ type: "item", id: "@item(Retry budgets)" }],
              reason: "Goes past your Retry budgets piece: when to shed load instead of retrying.",
            },
          },
        ],
      },
      { text: "Suggested one article." },
    ]);
    const receipt = await runtime.run(userId, { kind: "discover" }, "discover:2026-W50");
    expect(receipt.status).toBe("submitted");
    await settleAll(userId);

    // The run names the Topics to search on, never one the owner avoids.
    expect(requests[0]).toMatch(/Topic: Message queues/);
    expect(requests[0]).not.toMatch(/Topic: Celebrity gossip/);
    // It also sees what the owner actually saved, so it can search from specifics.
    expect(requests[0]).toMatch(/\[item:[^\]]+\] “Retry budgets”/);
    expect(requests[0]).toMatch(/never from a Topic name alone/);
    // Material on a Topic the owner avoids is never a seed.
    expect(requests[0]).not.toContain(gossip);
    // The three generic suggestions were refused, each saying why.
    expect(requests[2]).toMatch(/primer or overview/);
    expect(requests[2]).toMatch(/the item, highlight or page in the library it builds on/);
    expect(requests[2]).toMatch(/never says which of the things it cites/);
    // The search went to the gateway's Web Search API with the configured provider.
    const [search] = gateway.callsFor("websearch");
    expect(search).toMatchObject({
      model: "ceramic",
      body: { query: "message queue backpressure", limit: 8 },
    });
    // The model saw which results the library already holds; addresses that are not web pages
    // are left out.
    expect(requests[1]).toMatch(/blog\.example\/delivery[^}]*in the library/);
    expect(requests[1]).not.toMatch(/ftp:\/\//);

    const [acquisition] = (await json("/acquisitions", cookie, AcquisitionList)).acquisitions;
    expect(acquisition).toMatchObject({
      url: "https://queues.example/backpressure-in-practice",
      origin: "web_search",
      state: "pending",
      reason: "Goes past your Retry budgets piece: when to shed load instead of retrying.",
    });
    // Its card shows what it builds on.
    const [card] = (await json("/bulletin", cookie, CardList)).cards;
    expect(card?.refs.map((r) => [r.type, r.label])).toEqual([
      ["acquisition", "Backpressure in practice: keeping queues healthy"],
      ["item", "Retry budgets"],
    ]);
    // Each search is metered like a model call, at the configured price per search.
    const usage = await env.DB.prepare(
      "SELECT priority, input_units, cost_micro_eur FROM usage WHERE user_id = ? AND workload = 'websearch'",
    )
      .bind(userId)
      .all<{ priority: string; input_units: number; cost_micro_eur: number }>();
    expect(usage.results).toEqual([{ priority: "optional", input_units: 1, cost_micro_eur: 215 }]);

    // The same week is the same run.
    expect((await runtime.run(userId, { kind: "discover" }, "discover:2026-W50")).reason).toBe(
      "already submitted",
    );
  });

  it("searches only in discovery runs, a few times a run, and not past 80% of the budget", async () => {
    const { id: userId } = await createUser();
    const tools = (kind: string) =>
      librarianTools({
        env: () => testEnv,
        userId: () => userId,
        notes: memoryRunNotes(),
        run: () => ({ id: `run-${kind}`, kind: kind as never, highlightId: null }),
      });
    const search = (kind: string) => {
      const tool = tools(kind).find((t) => t.name === "search_web");
      if (!tool) throw new Error("no search_web tool");
      return tool;
    };
    const execute = (tool: ReturnType<typeof search>, query: string) =>
      tool.execute({ query } as never, { conversationId: "c" } as never, {} as never) as Promise<{
        output: { text: string }[];
        isError?: boolean;
      }>;

    // Answering a question relies on the library only.
    const asked = await execute(search("ask"), "anything");
    expect(asked).toMatchObject({ isError: true });
    expect(asked.output[0]?.text).toMatch(/only for discovery/);

    const discovery = search("discover");
    for (let i = 0; i < SEARCHES_PER_RUN; i++)
      expect((await execute(discovery, `query ${i}`)).isError).toBeUndefined();
    expect((await execute(discovery, "one more")).output[0]?.text).toMatch(
      new RegExp(`at most ${SEARCHES_PER_RUN} searches`),
    );

    // A provider error is told to the model, not thrown.
    gateway.webSearchStatus = 400;
    const failed = await execute(search("discover"), "provider down");
    expect(failed.output[0]?.text).toMatch(/search failed \(web search failed \(400\)/);

    gateway.webSearchStatus = 200;
    await setSpent(userId, 0.85);
    const refused = await execute(search("discover"), "too late");
    // What the Librarian reads, and what its run says: no share and no amount (decision 840).
    expect(refused.output[0]?.text).toBe("Not done: discovery waits for now.");
    expect((await runtime.run(userId, { kind: "discover" }, "discover:budget")).reason).toBe(
      "fair use: discovery waits",
    );
  });

  it("is started by the schedule with one operation a week, and skipped with nothing to search on", async () => {
    const { id: userId } = await createUser();
    expect(isoWeek(Date.parse("2026-12-08T12:00:00Z"))).toBe("2026-W50");
    expect(isoWeek(Date.parse("2027-01-01T12:00:00Z"))).toBe("2026-W53");
    expect(isoWeek(Date.parse("2027-01-04T00:00:00Z"))).toBe("2027-W01");
    const started: { userId: string; kind: string; operationId: string | undefined }[] = [];
    const watching = {
      ...runtime,
      run: async (id: string, task: { kind: string }, operationId?: string) => {
        started.push({ userId: id, kind: task.kind, operationId });
        return { runId: "", status: "skipped" as const };
      },
    };
    const at = Date.parse("2026-12-08T06:00:00Z");
    await librarianSchedule(testEnv, watching as never, at);
    expect(started.filter((s) => s.userId === userId)).toEqual([
      { userId, kind: "review", operationId: "review:2026-12-08" },
      { userId, kind: "discover", operationId: "discover:2026-W50" },
    ]);
    // A library with no Topics and no interests in Membership has nothing to search on.
    expect(await runtime.run(userId, { kind: "discover" }, "discover:empty")).toEqual({
      runId: "",
      status: "skipped",
      reason: "no Topics or interests to search on yet",
    });
    expect(gateway.callsFor("websearch")).toEqual([]);
  });
});

describe("Membership and the interest profile", () => {
  it("are editable and loaded on every run", async () => {
    const { id: userId, cookie } = await createUser();
    const membership = await json("/membership", cookie, Membership);
    expect(membership.settings).toMatchObject({
      boldness: "balanced",
      pushNotifications: false,
      bulletinFrequency: "daily",
    });
    // What the Librarian may use is the admin's to set and to see: a member's answer says only
    // whether it is resting (decision 840).
    expect(membership.rest).toBeNull();
    expect(Object.keys(membership)).not.toContain("budgetEur");
    const updated = await json("/membership", cookie, Membership, {
      method: "PATCH",
      body: JSON.stringify({
        settings: {
          interests: ["distributed systems"],
          exclusions: ["sponsored"],
          boldness: "cautious",
        },
        notes: "Prefer primary sources over blog summaries.",
        // A member cannot set what they may use: the field is no part of the request any more.
        budgetEur: 30,
      }),
    });
    expect(updated).toMatchObject({
      notes: "Prefer primary sources over blog summaries.",
      rest: null,
    });
    const allowance = await env.DB.prepare(
      "SELECT monthly_budget_micro_eur AS allowance FROM users WHERE id = ?",
    )
      .bind(userId)
      .first<{ allowance: number }>();
    expect(allowance?.allowance).toBe(50_000_000);
    const corrected = await call("/interests", {
      method: "PUT",
      cookie,
      body: JSON.stringify({ kind: "site", key: "news.example", correction: -0.8 }),
    });
    expect(corrected.status).toBe(200);
    expect((await json("/interests", cookie, InterestProfile)).interests[0]).toMatchObject({
      kind: "site",
      key: "news.example",
      correction: -0.8,
      weight: -0.8,
    });

    await addEntries(userId, [
      { title: "A sponsored post", url: "https://g.example/ad" },
      { title: "Consensus explained", url: "https://g.example/consensus" },
    ]);
    const requests = await recorded([
      { tools: [{ name: "list_queue", arguments: {} }] },
      { text: "Nothing to suggest." },
    ]);
    await runtime.run(userId, { kind: "periodicals" }, "with-membership");
    await settleAll(userId);
    // Both requests of the run carried Membership, the notes and the profile.
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request).toMatch(/Interests: distributed systems/);
      expect(request).toMatch(/Exclusions \(never suggest\): sponsored/);
      expect(request).toMatch(/Boldness: cautious/);
      expect(request).toMatch(/Prefer primary sources over blog summaries\./);
      expect(request).toMatch(/site "news\.example": -0\.80 \(set by the owner\)/);
    }
    // The exclusion kept the sponsored entry from the model altogether.
    expect(requests[0]).not.toMatch(/A sponsored post/);
  });

  it("learns the profile from behaviour, and the owner's correction wins", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await addItem(userId, "On Raft", { url: "https://raft.example/post" });
    const actions = new LibrarianActions(env.DB, userId);
    await actions.setGroups("topic", itemId, ["Consensus"], [], "Fits.");
    for (const kind of ["saved", "opened"])
      await env.DB.prepare(
        "INSERT INTO events (id, user_id, kind, target_type, target_id, created_at) VALUES (?, ?, ?, 'item', ?, ?)",
      )
        .bind(newId(), userId, kind, itemId, Date.now())
        .run();
    await recorded([{ text: "Nothing." }]);
    await runtime.run(userId, { kind: "review" }, "learn");
    await settleAll(userId);
    const learned = (await json("/interests", cookie, InterestProfile)).interests;
    expect(learned.find((i) => i.kind === "topic" && i.key === "Consensus")).toMatchObject({
      learned: 1,
      weight: 1,
      evidence: 2,
    });
    expect(learned.find((i) => i.kind === "site")).toMatchObject({
      key: "raft.example",
      weight: 1,
    });
    await call("/interests", {
      method: "PUT",
      cookie,
      body: JSON.stringify({ kind: "topic", key: "consensus", correction: 0.2 }),
    });
    const after = (await json("/interests", cookie, InterestProfile)).interests;
    expect(after.find((i) => i.key === "Consensus")).toMatchObject({
      learned: 1,
      correction: 0.2,
      weight: 0.2,
    });
  });

  it("changes only what a change names, and keeps every other setting (decision 825)", async () => {
    // A connector with two account fields, to change one of them.
    const pair = {
      ...counterConnector,
      kind: "pair",
      label: "Pair",
      accountFields: [
        { name: "first", label: "First", type: "text" as const, required: false },
        { name: "second", label: "Second", type: "text" as const, required: false },
      ],
    };
    const unregister = [registerConnector(counterConnector), registerConnector(pair)];
    try {
      const { cookie } = await createUser();
      const change = (body: unknown) =>
        json("/membership", cookie, Membership, { method: "PATCH", body: JSON.stringify(body) });
      const set = {
        interests: ["distributed systems"],
        exclusions: ["sponsored"],
        boldness: "bold",
        bulletinFrequency: "weekly",
        recall: true,
        pushNotifications: true,
        connectors: { counter: { prefix: "№ " }, pair: { first: "one", second: "two" } },
        publicist: { formats: ["article"], pitchesPerWeek: 5, notes: "For engineers." },
      };
      const whole = await change({ settings: set, notes: "Short answers." });
      expect(whole.settings).toEqual(set);
      // One box is ticked: no other setting goes back to its default.
      const box = await change({ settings: { recall: false } });
      expect(box.settings).toEqual({ ...set, recall: false });
      expect(box).toMatchObject({ notes: "Short answers." });
      // One of the Publicist's settings, and one field of one connector.
      const parts = await change({
        settings: {
          publicist: { notes: "For designers." },
          connectors: { pair: { second: "2" } },
        },
      });
      expect(parts.settings).toEqual({
        ...set,
        recall: false,
        connectors: { counter: { prefix: "№ " }, pair: { first: "one", second: "2" } },
        publicist: { formats: ["article"], pitchesPerWeek: 5, notes: "For designers." },
      });
      // The notes alone.
      const notes = await change({ notes: "Longer answers." });
      expect(notes).toMatchObject({ notes: "Longer answers." });
      expect(notes.settings).toEqual(parts.settings);
      // A list that is emptied is a change too.
      expect((await change({ settings: { exclusions: [] } })).settings.exclusions).toEqual([]);
    } finally {
      for (const done of unregister) done();
    }
  });

  it("keeps every change when saves overlap, as from two devices (decision 825)", async () => {
    const { id: userId, cookie } = await createUser();
    const change = (body: unknown) =>
      json("/membership", cookie, Membership, { method: "PATCH", body: JSON.stringify(body) });
    await change({ settings: { interests: ["distributed systems"], boldness: "bold" }, notes: "" });
    // Six saves at once, each of something else. A save that wrote back the row it had read
    // would put back what another had just changed.
    await Promise.all([
      change({ settings: { recall: false } }),
      change({ settings: { boldness: "cautious" } }),
      change({ settings: { exclusions: ["sponsored"] } }),
      change({ settings: { publicist: { notes: "For designers." } } }),
      change({ settings: { publicist: { pitchesPerWeek: 5 } } }),
      change({ notes: "Short answers." }),
    ]);
    const after = await json("/membership", cookie, Membership);
    expect(after.settings).toMatchObject({
      interests: ["distributed systems"],
      exclusions: ["sponsored"],
      boldness: "cautious",
      recall: false,
      publicist: { notes: "For designers.", pitchesPerWeek: 5 },
    });
    expect(after).toMatchObject({ notes: "Short answers." });
    // The change row of a save holds the row as the save left it, and nothing of money.
    const last = await change({ settings: { recall: true } });
    const row = await env.DB.prepare(
      "SELECT fields FROM changes WHERE user_id = ? AND entity = 'membership' ORDER BY cursor DESC LIMIT 1",
    )
      .bind(userId)
      .first<{ fields: string }>();
    expect(JSON.parse(row?.fields ?? "{}")).toEqual({
      settings: last.settings,
      notes: "Short answers.",
      updatedAt: last.updatedAt,
    });
  });

  it("makes a row from before a setting existed whole at its next change", async () => {
    const { id: userId, cookie } = await createUser();
    await env.DB.prepare(
      "INSERT INTO memberships (user_id, settings, notes, created_at, updated_at) VALUES (?, ?, 'Old notes.', 1, 1)",
    )
      .bind(userId, JSON.stringify({ interests: ["typography"], publicist: { notes: "Plain." } }))
      .run();
    const changed = await json("/membership", cookie, Membership, {
      method: "PATCH",
      body: JSON.stringify({ settings: { recall: false } }),
    });
    const stored = await env.DB.prepare("SELECT settings, notes FROM memberships WHERE user_id = ?")
      .bind(userId)
      .first<{ settings: string; notes: string }>();
    // What was stored is kept, what was missing has its default, and the change is in it.
    expect(JSON.parse(stored?.settings ?? "{}")).toEqual({
      ...MembershipSettings.parse({}),
      interests: ["typography"],
      recall: false,
      publicist: { ...MembershipSettings.parse({}).publicist, notes: "Plain." },
    });
    expect(JSON.parse(stored?.settings ?? "{}")).toEqual(changed.settings);
    expect(stored?.notes).toBe("Old notes.");
  });

  it("holds connectors' account settings as their own section (decision 147)", async () => {
    const unregister = registerConnector(counterConnector);
    try {
      const { id: userId, cookie } = await createUser();
      const membership = await json("/membership", cookie, Membership);
      expect(membership.connectorSections).toEqual([
        { kind: "counter", label: "Counter", fields: counterConnector.accountFields },
      ]);
      await json("/membership", cookie, Membership, {
        method: "PATCH",
        body: JSON.stringify({
          settings: { connectors: { counter: { prefix: "№ ", other: "dropped" } } },
        }),
      });
      expect((await json("/membership", cookie, Membership)).settings.connectors).toEqual({
        counter: { prefix: "№ " },
      });
      const subscribed = await call("/sources", {
        method: "POST",
        cookie,
        body: JSON.stringify({ kind: "counter", settings: { base: "https://count.example" } }),
      });
      const source = (await subscribed.json()) as { id: string };
      await new Periodicals(env.DB, userId).check(source.id, { fetch: fetch, now: Date.now() });
      const entries = await new Periodicals(env.DB, userId).listEntries({ limit: 10 } as never);
      expect(entries.entries[0]?.title).toBe("№ Entry 1");
    } finally {
      unregister();
    }
  });
});

describe("the budget", () => {
  it("stops discovery and insights at 80%; replies and questions continue", async () => {
    const { id: userId, cookie } = await createUser();
    await setSpent(userId, 0.85);
    await addEntries(userId, [{ title: "Queues at scale", url: "https://h.example/q" }]);
    await addItem(userId, "Something forgotten", { ageDays: 45 });
    const before = faux.state.callCount;
    expect((await runtime.run(userId, { kind: "periodicals" }, "b1")).reason).toMatch(
      /^fair use: /,
    );
    const review = await runtime.run(userId, { kind: "review" }, "b2");
    expect(review).toMatchObject({ status: "done", reason: expect.stringMatching(/fair use: /) });
    expect(faux.state.callCount).toBe(before);
    // The daily review itself needs no model and still ran.
    expect(
      (await json("/activity", cookie, ActivityList)).activities.map((a) => a.action),
    ).toContain("move_to_stacks");

    // Chat is a standard call: it goes on past 80% (decision 230).
    await recorded([{ text: "Understood." }]);
    expect(
      (
        await call("/chat", {
          method: "POST",
          cookie,
          body: JSON.stringify({ body: "More papers, yes." }),
        })
      ).status,
    ).toBe(202);
    await settleAll(userId);
    expect(faux.state.callCount).toBe(before + 1);
    // Agent calls are metered like every other model call.
    const usage = await env.DB.prepare(
      "SELECT priority, input_units, output_units FROM usage WHERE user_id = ? AND workload = 'agent'",
    )
      .bind(userId)
      .all();
    expect(usage.results).toEqual([
      { priority: "standard", input_units: expect.any(Number), output_units: expect.any(Number) },
    ]);
    expect(usage.results[0]?.input_units).toBeGreaterThan(0);
  });

  it("at 100% only essential enrichment of new saves continues", async () => {
    const { id: userId, cookie } = await createUser();
    await setSpent(userId, 1);
    const before = faux.state.callCount;
    const asked = await call("/chat", {
      method: "POST",
      cookie,
      body: JSON.stringify({ body: "What did I read on queues?" }),
    });
    expect(asked.status).toBe(429);
    expect(faux.state.callCount).toBe(before);
    // A new save is still enriched (its decision and embedding calls are essential).
    const itemId = await saveAndProcess(
      cookie,
      "https://blog.example/at-limit",
      article("Saved at the limit", [
        "A paragraph long enough for extraction to keep, about saving things at the budget limit.",
        "Another paragraph long enough for extraction to keep, about what still runs.",
      ]),
    );
    expect(Item.parse(await (await call(`/items/${itemId}`, { cookie })).json()).enrichment).toBe(
      "done",
    );
    await drainQueue();
  });
});

describe("activity records", () => {
  it("are kept per user", async () => {
    const alice = await createUser();
    const bob = await createUser();
    const item = await addItem(alice.id, "Alice's");
    const moved = await new LibrarianActions(env.DB, alice.id).ageToStacks(item, "Old.");
    if (!("ok" in moved)) throw new Error(moved.error);
    expect(
      (await call(`/activity/${moved.activityId}/undo`, { method: "POST", cookie: bob.cookie }))
        .status,
    ).toBe(404);
    expect((await new Activities(env.DB, bob.id).list()).activities).toEqual([]);
  });

  it("are listed by place and by role, so an item's change is found past the Encyclopedia's upkeep (#369)", async () => {
    const { id: userId, cookie } = await createUser();
    const activities = new Activities(env.DB, userId);
    const at = Date.now();
    const statements: D1PreparedStatement[] = [];
    const add = (n: number, targetType: string, role?: "publicist" | "assistant") =>
      statements.push(
        ...activities.record(
          {
            id: `${userId}-${String(n).padStart(3, "0")}`,
            action: `act_on_${targetType}`,
            targetType,
            targetId: `${targetType}-1`,
            summary: `Changed ${targetType} ${n}`,
            reason: "A test.",
            undo: [],
            ...(role ? { role } : {}),
          },
          at - n * 1000,
        ).statements,
      );
    // Sixty revisions of a page since the one change to an item: more than a page of the log.
    for (let n = 0; n < 60; n++) add(n, "page");
    add(60, "item");
    add(61, "source");
    add(62, "draft", "publicist");
    add(63, "highlight", "assistant");
    add(64, "page_comment");
    add(65, "memory");
    await env.DB.batch(statements);
    const list = async (query: string) =>
      (await json(`/activity${query}`, cookie, ActivityList)).activities.map((a) => a.targetType);

    const all = await json("/activity", cookie, ActivityList);
    expect(all.activities.map((a) => a.targetType)).toEqual(
      Array.from({ length: 50 }, () => "page"),
    );
    expect(all.next).not.toBeNull();
    // The Library is what no other place holds, so a new kind of change is never unfindable.
    expect(await list("?about=library")).toEqual(["item", "highlight", "memory"]);
    expect(await list("?about=periodicals")).toEqual(["source"]);
    expect(await list("?about=writing")).toEqual(["draft"]);
    expect(await list("?role=assistant")).toEqual(["highlight"]);
    expect(await list("?role=publicist&about=library")).toEqual([]);
    // A filtered list pages like the whole one.
    const first = await json("/activity?about=encyclopedia", cookie, ActivityList);
    expect(first.activities).toHaveLength(50);
    const rest = await json(
      `/activity?about=encyclopedia&before=${encodeURIComponent(first.next ?? "")}`,
      cookie,
      ActivityList,
    );
    expect(rest.activities.map((a) => a.targetType)).toEqual([
      ...Array.from({ length: 10 }, () => "page"),
      "page_comment",
    ]);
    expect(rest.next).toBeNull();
    for (const query of ["?about=everything", "?role=admin"])
      expect((await call(`/activity${query}`, { cookie })).status, query).toBe(400);
  });
});
