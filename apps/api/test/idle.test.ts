/**
 * The Librarian's scheduled runs cost nothing on a day with nothing to do (decision 990, issue
 * #437): a member who stays away gets no model call, and one who is here gets the runs that have
 * something to work on.
 */
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { SEEN_STEP_MS, SEEN_WITHIN_MS, SLICE_EVERY_MS } from "../src/agent/idle";
import type { AgentRuntime, AgentTask } from "../src/agent/runtime";
import { agentRuntime } from "../src/agent/runtime";
import { encyclopediaSchedule, librarianSchedule } from "../src/agent/schedule";
import { AssistantService } from "../src/assistant-service";
import { forgetSessions } from "../src/auth";
import { LibrarianActions } from "../src/librarian";
import { newId } from "../src/util";
import { faux, type RecordedTurn, replay } from "./agent";
import { call, createUser, testEnv } from "./helpers";

const DAY = 24 * 3600_000;
/** The test files share one database: no tick's hundred places, so this test's member has one. */
const EVERYONE = { limit: -1 };
const real = agentRuntime(testEnv);
const librarian = (userId: string) => env.LIBRARIAN.get(env.LIBRARIAN.idFromName(userId));

/** A runtime that notes what the schedule starts for one user and starts nothing. */
function recorder(userId: string) {
  const calls: string[] = [];
  const runtime = {
    run: async (id: string, task: AgentTask) => {
      if (id === userId) calls.push(task.kind);
      return { runId: "", status: "skipped" as const };
    },
  } as unknown as AgentRuntime;
  return { calls, runtime };
}

async function seenAt(userId: string): Promise<number | null> {
  const row = await env.DB.prepare("SELECT seen_at FROM users WHERE id = ?")
    .bind(userId)
    .first<{ seen_at: number | null }>();
  return row?.seen_at ?? null;
}

const setSeen = (userId: string, at: number | null) =>
  env.DB.prepare("UPDATE users SET seen_at = ? WHERE id = ?").bind(at, userId).run();

/** A page of the Encyclopedia and an unread feed entry, stored directly. */
async function pageAndEntry(userId: string, at: number) {
  const sourceId = newId();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO pages (id, user_id, kind, title, created_at, updated_at)
       VALUES (?, ?, 'concept', 'Idle days', ?, ?)`,
    ).bind(newId(), userId, at, at),
    env.DB.prepare(
      `INSERT INTO sources (id, user_id, kind, address, title, status, next_check_at, created_at, updated_at)
       VALUES (?, ?, 'feed', ?, 'Field Notes', 'ok', ?, ?, ?)`,
    ).bind(sourceId, userId, `https://fieldnotes.example.org/${sourceId}/feed`, at + DAY, at, at),
    env.DB.prepare(
      `INSERT INTO entries (id, user_id, source_id, key, url, title, sort_at, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, 'one', 'https://fieldnotes.example.org/one', 'One', ?, ?, ?, ?)`,
    ).bind(newId(), userId, sourceId, at, at + 30 * DAY, at, at),
  ]);
}

async function addItem(userId: string, at = Date.now()) {
  const id = newId();
  await env.DB.prepare(
    `INSERT INTO items (id, user_id, type, url, title, status, shelf, shelf_changed_at, touched_at, created_at, updated_at)
     VALUES (?, ?, 'article', ?, 'Backoff with jitter', 'ready', 'reading', ?, ?, ?, ?)`,
  )
    .bind(id, userId, `https://example.com/${id}`, at, at, at, at)
    .run();
}

async function settleAll(userId: string) {
  const stub = librarian(userId);
  for (const run of await stub.runs()) await stub.settle(run.id);
}

const insightsRuns = async (userId: string) =>
  (await librarian(userId).runs()).filter((run) => run.kind === "insights").length;

describe("a member is noted as here", () => {
  it("when a session is checked, at most once an hour", async () => {
    const { id, cookie } = await createUser();
    await setSeen(id, null);
    const before = Date.now();
    expect((await call("/me", { cookie })).status).toBe(200);
    expect(await seenAt(id)).toBeGreaterThanOrEqual(before);

    // Seen half an hour ago: a check writes nothing.
    const halfAnHour = Date.now() - SEEN_STEP_MS / 2;
    await setSeen(id, halfAnHour);
    forgetSessions();
    expect((await call("/me", { cookie })).status).toBe(200);
    expect(await seenAt(id)).toBe(halfAnHour);

    // Seen two hours ago: the next check notes the member again.
    await setSeen(id, Date.now() - 2 * SEEN_STEP_MS);
    forgetSessions();
    expect((await call("/me", { cookie })).status).toBe(200);
    expect(await seenAt(id)).toBeGreaterThanOrEqual(before);
  });
});

describe("the schedule on a day with nothing to do", () => {
  it("when the member's assistant uses the connector, as when they use the app", async () => {
    const { id } = await createUser();
    await env.DB.prepare("UPDATE users SET seen_at = NULL WHERE id = ?").bind(id).run();
    const service = new AssistantService({} as ExecutionContext, testEnv);
    expect(await service.userActive(id)).toBe(true);
    expect(await seenAt(id)).toBeGreaterThan(Date.now() - 60_000);
    // A paused account is refused and not noted.
    await env.DB.prepare("UPDATE users SET seen_at = NULL, paused_at = 1 WHERE id = ?")
      .bind(id)
      .run();
    expect(await service.userActive(id)).toBe(false);
    expect(await seenAt(id)).toBeNull();
  });

  it("starts only the review, which asks no model, for a member who stays away", async () => {
    const { id } = await createUser();
    const at = Date.now();
    await pageAndEntry(id, at - 10 * DAY);
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE users SET seen_at = ?, encyclopedia_upkeep_at = ?, encyclopedia_activity_at = ? WHERE id = ?",
      ).bind(at - SEEN_WITHIN_MS - DAY, at - SLICE_EVERY_MS - DAY, at - 30 * DAY, id),
    ]);
    const away = recorder(id);
    await librarianSchedule(testEnv, away.runtime, at, EVERYONE);
    await encyclopediaSchedule(testEnv, away.runtime, at, EVERYONE);
    expect(away.calls).toEqual(["review"]);

    // Back again: discovery, the reading of new entries and the week's upkeep start.
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET seen_at = ?, librarian_review_at = NULL WHERE id = ?").bind(
        at,
        id,
      ),
    ]);
    const back = recorder(id);
    await librarianSchedule(testEnv, back.runtime, at, EVERYONE);
    await encyclopediaSchedule(testEnv, back.runtime, at, EVERYONE);
    expect(back.calls).toEqual(["review", "discover", "periodicals", "upkeep"]);

    // An admin's "Run now" does not ask whether the member is here.
    await setSeen(id, at - SEEN_WITHIN_MS - DAY);
    const forced = recorder(id);
    await librarianSchedule(testEnv, forced.runtime, at, { force: true });
    await encyclopediaSchedule(testEnv, forced.runtime, at, { force: true });
    expect(forced.calls).toEqual(["review", "discover", "periodicals", "upkeep"]);
  });

  it('reads the feeds of every member on an admin\'s "Run now", however many there are', async () => {
    const at = Date.now();
    const members = [(await createUser()).id, (await createUser()).id];
    for (const id of members) await pageAndEntry(id, at - DAY);
    const read = new Set<string>();
    const runtime = {
      run: async (id: string, task: AgentTask) => {
        if (task.kind === "periodicals") read.add(id);
        return { runId: "", status: "skipped" as const };
      },
    } as unknown as AgentRuntime;
    await librarianSchedule(testEnv, runtime, at, { force: true, limit: 1 });
    expect(members.filter((id) => !read.has(id))).toEqual([]);
  });

  it("tends pages daily while material arrives, and weekly when none does", async () => {
    const { id } = await createUser();
    const at = Date.now();
    await pageAndEntry(id, at - 10 * DAY);
    const upkeeps = async () => {
      const { calls, runtime } = recorder(id);
      await encyclopediaSchedule(testEnv, runtime, at, EVERYONE);
      return calls.filter((kind) => kind === "upkeep").length;
    };
    const set = (upkeepAt: number, activityAt: number) =>
      env.DB.prepare(
        "UPDATE users SET encyclopedia_upkeep_at = ?, encyclopedia_activity_at = ? WHERE id = ?",
      )
        .bind(upkeepAt, activityAt, id)
        .run();

    // Tended two days ago and nothing new since: the member is here, but there is nothing to do.
    await set(at - 2 * DAY, at - 10 * DAY);
    expect(await upkeeps()).toBe(0);
    // New material since: tended today.
    await set(at - 2 * DAY, at - DAY);
    expect(await upkeeps()).toBe(1);
    // Nothing new for over a week: the rotating slice has its turn.
    await set(at - SLICE_EVERY_MS - DAY, at - 30 * DAY);
    expect(await upkeeps()).toBe(1);
    // Tended within the day: never twice.
    await set(at - DAY / 2, at);
    expect(await upkeeps()).toBe(0);
  });
});

describe("the daily review", () => {
  it("asks the model only when the member added something since it last did", async () => {
    const { id } = await createUser();
    await addItem(id, Date.now() - 3 * DAY);
    await addItem(id, Date.now() - DAY);
    const turns = [{ text: "Nothing worth a card." }] satisfies RecordedTurn[];

    faux.setResponses(replay(turns, []));
    expect((await real.run(id, { kind: "review" }, "review:idle-1")).status).toBe("submitted");
    await settleAll(id);
    expect(await insightsRuns(id)).toBe(1);

    // The next day nothing was added: the review does its housekeeping and no run starts.
    expect(await real.run(id, { kind: "review" }, "review:idle-2")).toMatchObject({
      status: "done",
      reason: "nothing new to look at",
    });
    expect(await insightsRuns(id)).toBe(1);

    // The Librarian's own work is no material: merging two items moves the note on one of them,
    // which changes the note, and the next review still has nothing new to look at.
    const [kept, dup] = await env.DB.prepare(
      "SELECT id FROM items WHERE user_id = ? ORDER BY created_at",
    )
      .bind(id)
      .all<{ id: string }>()
      .then(({ results }) => results.map((row) => row.id));
    if (!kept || !dup) throw new Error("the member has two items");
    await env.DB.prepare(
      "INSERT INTO notes (id, user_id, item_id, target_type, target_id, body, created_at, updated_at) VALUES (?, ?, ?, 'item', ?, 'An old note.', ?, ?)",
    )
      .bind(newId(), id, dup, dup, Date.now() - 2 * DAY, Date.now() - 2 * DAY)
      .run();
    const merged = await new LibrarianActions(env.DB, id).mergeItems(dup, kept, "Saved twice.");
    if (!("ok" in merged)) throw new Error(merged.error);
    const note = await env.DB.prepare("SELECT item_id, updated_at FROM notes WHERE user_id = ?")
      .bind(id)
      .first<{ item_id: string; updated_at: number }>();
    expect(note?.item_id).toBe(kept);
    expect(note?.updated_at).toBeGreaterThan(Date.now() - DAY);
    expect(await real.run(id, { kind: "review" }, "review:idle-merge")).toMatchObject({
      status: "done",
      reason: "nothing new to look at",
    });
    expect(await insightsRuns(id)).toBe(1);

    // Something new: the model is asked again.
    await addItem(id);
    faux.setResponses(replay(turns, []));
    expect((await real.run(id, { kind: "review" }, "review:idle-3")).status).toBe("submitted");
    await settleAll(id);
    expect(await insightsRuns(id)).toBe(2);

    // The schedule's own "Run now" looks on a day the schedule has reviewed already and found
    // nothing new: its operation is its own, so the day's record does not answer for it.
    const at = Date.now();
    const only = (runtime: AgentRuntime): AgentRuntime =>
      ({
        run: (userId: string, task: AgentTask, operationId?: string) =>
          userId === id
            ? runtime.run(userId, task, operationId)
            : Promise.resolve({ runId: "", status: "skipped" as const }),
      }) as unknown as AgentRuntime;
    await env.DB.prepare("UPDATE users SET librarian_review_at = 0, seen_at = 0 WHERE id = ?")
      .bind(id)
      .run();
    await librarianSchedule(testEnv, only(real), at, EVERYONE);
    await settleAll(id);
    expect(await insightsRuns(id)).toBe(2);
    faux.setResponses(replay(turns, []));
    await librarianSchedule(testEnv, only(real), at, { force: true, limit: -1 });
    await settleAll(id);
    expect(await insightsRuns(id)).toBe(3);

    // "Run now" looks whether or not anything is new.
    faux.setResponses(replay(turns, []));
    expect((await real.run(id, { kind: "review", always: true }, "review:idle-4")).status).toBe(
      "submitted",
    );
    await settleAll(id);
    expect(await insightsRuns(id)).toBe(4);
  });
});
