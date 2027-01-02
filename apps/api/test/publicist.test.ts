/**
 * Milestone 9: the Publicist. The model is replaced by recorded runs (test/agent.ts), so each test
 * shows what the Publicist and the Librarian's grounding check do with a given reply, offline.
 */
import { env } from "cloudflare:test";
import {
  Activity,
  ActivityList,
  Draft,
  DraftList,
  Membership,
  type MembershipSettings,
  Pitch,
  PitchList,
  type SourceRef,
} from "@library/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cardTools } from "../src/agent/cards";
import { draftProblem, groundingTools, publicistTools } from "../src/agent/publicist";
import { memoryRunNotes } from "../src/agent/run-notes";
import { agentRuntime } from "../src/agent/runtime";
import { publicistSchedule } from "../src/agent/schedule";
import { librarianTools } from "../src/agent/tools";
import {
  CHECK_RETRY_MS,
  PublicistActions,
  pitchQuota,
  sameTopic,
  WritingDesk,
} from "../src/publicist";
import { newId } from "../src/util";
import { faux, type RecordedTurn, replay } from "./agent";
import { call, createUser, drainQueue, queued, resetModels, testEnv } from "./helpers";
import { article, highlightPassage, saveAndProcess } from "./intelligence";

const DAY = 24 * 3600_000;
const runtime = agentRuntime(testEnv);
const librarian = (userId: string) => env.LIBRARIAN.get(env.LIBRARIAN.idFromName(userId));
const settings = (over: Partial<MembershipSettings["publicist"]> = {}) => ({
  formats: ["x", "linkedin", "article"] as ("x" | "linkedin" | "article")[],
  pitchesPerWeek: 3,
  notes: "",
  ...over,
});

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

/** The model's replies, in order; every request's text is kept in the returned list. */
function recorded(turns: RecordedTurn[]): string[] {
  const requests: string[] = [];
  faux.setResponses(replay(turns, requests));
  return requests;
}

async function settleAll(userId: string) {
  const stub = librarian(userId);
  const results = [];
  for (const run of await stub.runs()) results.push(await stub.settle(run.id));
  return results;
}

/** An item stored directly, optionally marked "not for publication". */
async function addItem(userId: string, title: string, notForPublication = false): Promise<string> {
  const id = newId();
  const at = Date.now();
  await env.DB.prepare(
    `INSERT INTO items (id, user_id, type, url, title, status, queued, not_for_publication, created_at, updated_at)
     VALUES (?, ?, 'article', ?, ?, 'ready', 1, ?, ?, ?)`,
  )
    .bind(id, userId, `https://example.com/${id}`, title, notForPublication ? 1 : 0, at, at)
    .run();
  return id;
}

/** A highlight (and optional note) stored directly, made `ageDays` ago. */
async function addHighlight(
  userId: string,
  itemId: string,
  quote: string,
  options: { ageDays?: number; note?: string } = {},
): Promise<{ highlightId: string; noteId: string | null }> {
  const highlightId = newId();
  const at = Date.now() - (options.ageDays ?? 0) * DAY;
  await env.DB.prepare(
    `INSERT INTO highlights (id, user_id, item_id, quote, prefix, suffix, start_offset, end_offset, created_at, updated_at)
     VALUES (?, ?, ?, ?, '', '', 0, ?, ?, ?)`,
  )
    .bind(highlightId, userId, itemId, quote, quote.length, at, at)
    .run();
  let noteId: string | null = null;
  if (options.note) {
    noteId = newId();
    await env.DB.prepare(
      `INSERT INTO notes (id, user_id, item_id, target_type, target_id, body, created_at, updated_at)
       VALUES (?, ?, ?, 'highlight', ?, ?, ?, ?)`,
    )
      .bind(noteId, userId, itemId, highlightId, options.note, at, at)
      .run();
  }
  return { highlightId, noteId };
}

/** Five highlights this week (one pitch's worth of reading) on a new item. */
async function busyWeek(userId: string, title = "Queues at scale") {
  const itemId = await addItem(userId, title);
  const ids: string[] = [];
  for (let i = 1; i <= 5; i++)
    ids.push(
      (
        await addHighlight(
          userId,
          itemId,
          `Backpressure lesson ${i}: slow consumers need bounded queues.`,
        )
      ).highlightId,
    );
  return { itemId, highlightIds: ids };
}

async function addToCollection(userId: string, itemId: string, notForPublication: boolean) {
  const collectionId = newId();
  const at = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO collections (id, user_id, name, not_for_publication, used_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(collectionId, userId, `Work ${collectionId}`, notForPublication ? 1 : 0, at, at, at),
    env.DB.prepare(
      "INSERT INTO collection_items (id, user_id, collection_id, item_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(newId(), userId, collectionId, itemId, at, at),
  ]);
  return collectionId;
}

/** A pitch written and checked directly, shown on the Writing desk. */
async function shownPitch(
  userId: string,
  refs: { highlightId: string; noteId?: string | null; itemId?: string },
  over: { format?: "x" | "linkedin" | "article"; topic?: string } = {},
) {
  const actions = new PublicistActions(env.DB, userId);
  const support: SourceRef[] = [{ type: "highlight", id: refs.highlightId }];
  if (refs.noteId) support.push({ type: "note", id: refs.noteId });
  const created = await actions.createPitch(
    {
      angle: "Bounded queues are a kindness to the slow consumer.",
      whyNow: "Five highlights on backpressure this week.",
      format: over.format ?? "linkedin",
      topic: over.topic ?? "Backpressure and bounded queues",
      claims: [
        {
          text: "Slow consumers need bounded queues.",
          refs: [{ type: "highlight", id: refs.highlightId }],
        },
      ],
      support,
    },
    "Strong theme in this week's highlights.",
  );
  if (!("ok" in created)) throw new Error(created.error);
  const desk = new WritingDesk(env.DB, userId);
  const pitch = await desk.storedPitch(created.id);
  if (!pitch) throw new Error("no pitch");
  await actions.recordCheck(
    pitch,
    [{ claim: 1, supported: true, reason: "The highlight says so." }],
    null,
  );
  return created.id;
}

const PITCH_ARGS = {
  angle: "Bounded queues protect slow consumers from their own success.",
  whyNow: "You highlighted five passages on backpressure this week.",
  format: "linkedin",
  topic: "Backpressure in queue consumers",
  claims: [
    {
      text: "Slow consumers need bounded queues.",
      refs: [{ type: "highlight", id: "@highlight(lesson 1)" }],
    },
  ],
  support: [{ type: "highlight", id: "@highlight(lesson 1)" }],
  reason: "A clear theme in this week's highlights.",
};

beforeEach(() => {
  queued.length = 0;
  resetModels();
  faux.setResponses([]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("pitches", () => {
  it("contain an angle, why now, a format and supporting highlights and notes", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(
      cookie,
      "https://blog.example/backpressure",
      article("Backpressure, explained", [
        "A queue without a bound hides overload until memory runs out.",
        "Bounded queues push back on producers, which keeps latency predictable.",
        "Dropping work on purpose is better than dropping it by accident.",
        "Retries without jitter turn one slow second into a thundering herd.",
        "Measure queue depth, not only throughput.",
      ]),
    );
    await highlightPassage(
      cookie,
      itemId,
      "A queue without a bound hides overload",
      "This is the outage we had in March.",
    );
    await highlightPassage(cookie, itemId, "Bounded queues push back on producers");
    await highlightPassage(cookie, itemId, "Dropping work on purpose");
    await highlightPassage(
      cookie,
      itemId,
      "Measure queue depth",
      "We only graph throughput today.",
    );
    queued.length = 0;

    const requests = recorded([
      {
        tools: [
          {
            name: "propose_pitch",
            arguments: {
              angle: "An unbounded queue is an outage you have not had yet.",
              whyNow: "Four highlights and two notes on backpressure this week.",
              format: "linkedin",
              topic: "Unbounded queues hide overload",
              claims: [
                {
                  text: "An unbounded queue hides overload until memory runs out.",
                  refs: [{ type: "highlight", id: "@highlight(hides overload)" }],
                },
                {
                  text: "Bounded queues keep latency predictable by pushing back on producers.",
                  refs: [{ type: "highlight", id: "@highlight(push back on producers)" }],
                },
              ],
              support: [
                { type: "highlight", id: "@highlight(hides overload)" },
                { type: "note", id: "@note(outage we had in March)" },
                { type: "highlight", id: "@highlight(push back on producers)" },
                { type: "note", id: "@note(only graph throughput)" },
              ],
              reason: "The owner's notes tie the reading to their own outage.",
            },
          },
        ],
      },
      { text: "One pitch." },
      // The Librarian's grounding check.
      {
        tools: [
          {
            name: "record_grounding",
            arguments: {
              verdicts: [
                { claim: 1, supported: true, reason: "The highlight says exactly this." },
                {
                  claim: 2,
                  supported: true,
                  reason: "The highlight says producers are pushed back.",
                },
              ],
            },
          },
        ],
      },
      { text: "Checked." },
    ]);
    const receipt = await runtime.run(userId, { kind: "pitches" }, "pitches:first");
    expect(receipt.status).toBe("submitted");
    await settleAll(userId);
    // The pitch run saw the material, the Publicist's instructions and Membership section.
    expect(requests[0]).toMatch(/You are the Publicist/);
    expect(requests[0]).toMatch(/Formats allowed: x/);
    expect(requests[0]).toMatch(/"A queue without a bound hides overload"/);
    expect(requests[0]).toMatch(/the owner's note on it: "This is the outage we had in March\."/);

    // Not shown until the Librarian has checked it.
    expect((await json("/pitches", cookie, PitchList)).pitches).toEqual([]);
    expect(queued.map((m) => m.stage)).toEqual(["ground"]);
    await drainQueue();
    await settleAll(userId);
    expect(requests[2]).toMatch(/You are the Librarian/);
    expect(requests[2]).toMatch(/Claim 1: An unbounded queue hides overload/);
    expect(requests[2]).toMatch(/highlighted: "A queue without a bound hides overload"/);

    const [pitch] = (await json("/pitches", cookie, PitchList)).pitches;
    expect(pitch).toMatchObject({
      angle: "An unbounded queue is an outage you have not had yet.",
      whyNow: "Four highlights and two notes on backpressure this week.",
      format: "linkedin",
      state: "ready",
      draftId: null,
    });
    expect(pitch?.support.map((s) => [s.type, s.quote, s.note])).toEqual([
      [
        "highlight",
        "A queue without a bound hides overload",
        "This is the outage we had in March.",
      ],
      ["note", "A queue without a bound hides overload", "This is the outage we had in March."],
      ["highlight", "Bounded queues push back on producers", null],
      ["note", "Measure queue depth", "We only graph throughput today."],
    ]);
    expect(
      pitch?.support.every((s) => s.itemId === itemId && s.title === "Backpressure, explained"),
    ).toBe(true);
    expect(pitch?.claims.map((c) => c.sources.map((s) => s.quote))).toEqual([
      ["A queue without a bound hides overload"],
      ["Bounded queues push back on producers"],
    ]);
    expect(pitch?.verdicts.map((v) => v.supported)).toEqual([true, true]);

    // Both roles logged what they did, each undoable.
    const log = (await json("/activity", cookie, ActivityList)).activities;
    expect(log.map((a) => [a.role, a.action])).toEqual([
      ["librarian", "check_pitch"],
      ["publicist", "propose_pitch"],
    ]);
  });

  it("are written only by a pitch run, never as a side effect of drafting", async () => {
    const tools = publicistTools({ env: () => testEnv, userId: () => "nobody", run: () => null });
    const write = tools.find((t) => t.name === "write_draft");
    const propose = tools.find((t) => t.name === "propose_pitch");
    const api = { conversationId: "none" } as never;
    expect(
      (
        (await (write as NonNullable<typeof write>).execute(
          { title: "t", body: "b" } as never,
          api,
          {} as never,
        )) as { isError?: boolean }
      ).isError,
    ).toBe(true);
    expect(
      (
        (await (propose as NonNullable<typeof propose>).execute(
          PITCH_ARGS as never,
          api,
          {} as never,
        )) as {
          isError?: boolean;
        }
      ).isError,
    ).toBe(true);
  });
});

describe("pitch volume", () => {
  it("follows reading and highlighting: none in a quiet week, more in a busy one", async () => {
    const quiet = await createUser();
    expect((await pitchQuota(env.DB, quiet.id, settings())).earned).toBe(0);

    const { id: userId } = await createUser();
    const itemId = await addItem(userId, "Notes on queues");
    // Old reading does not count: highlights from three weeks ago earn nothing this week.
    for (let i = 0; i < 6; i++)
      await addHighlight(userId, itemId, `Old passage ${i}`, { ageDays: 21 });
    expect(await pitchQuota(env.DB, userId, settings())).toMatchObject({ points: 0, earned: 0 });

    for (let i = 0; i < 4; i++) await addHighlight(userId, itemId, `Fresh passage ${i}`);
    expect((await pitchQuota(env.DB, userId, settings())).earned).toBe(0);
    await addHighlight(userId, itemId, "Fresh passage with a note", { note: "My view." });
    // Five highlights and a note: six points, one pitch.
    expect(await pitchQuota(env.DB, userId, settings())).toMatchObject({ points: 6, earned: 1 });

    // Reading items to the end counts double.
    const at = Date.now();
    for (let i = 0; i < 2; i++)
      await env.DB.prepare(
        "INSERT INTO events (id, user_id, kind, target_type, target_id, data, created_at) VALUES (?, ?, 'progress', 'item', ?, ?, ?)",
      )
        .bind(
          newId(),
          userId,
          await addItem(userId, `Finished ${i}`),
          JSON.stringify({ from: "in_progress", to: "done" }),
          at,
        )
        .run();
    expect(await pitchQuota(env.DB, userId, settings())).toMatchObject({ points: 10, earned: 2 });
    // Membership caps it, and 0 turns pitching off.
    expect((await pitchQuota(env.DB, userId, settings({ pitchesPerWeek: 1 }))).earned).toBe(1);
    expect((await pitchQuota(env.DB, userId, settings({ pitchesPerWeek: 0 }))).earned).toBe(0);
  });

  it("a quiet period produces no pitches and asks no model", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await addItem(userId, "Last month's reading");
    for (let i = 0; i < 10; i++)
      await addHighlight(userId, itemId, `Passage ${i} from last month`, { ageDays: 12 });
    const requests = recorded([{ text: "This must not be asked." }]);
    const receipt = await runtime.run(userId, { kind: "pitches" }, "pitches:quiet");
    expect(receipt).toMatchObject({
      status: "skipped",
      reason: expect.stringMatching(/quiet period/),
    });
    expect(await librarian(userId).runs()).toEqual([]);
    expect(requests).toEqual([]);
    expect((await json("/pitches", cookie, PitchList)).pitches).toEqual([]);
    const written = await env.DB.prepare("SELECT COUNT(*) AS n FROM pitches WHERE user_id = ?")
      .bind(userId)
      .first<{ n: number }>();
    expect(written?.n).toBe(0);
  });

  it("caps a run at what the week earns", async () => {
    const { id: userId } = await createUser();
    await busyWeek(userId);
    const second = {
      ...PITCH_ARGS,
      topic: "Retry storms and jitter",
      angle: "Jitter is the cheapest reliability fix.",
    };
    const requests = recorded([
      {
        tools: [
          { name: "propose_pitch", arguments: PITCH_ARGS },
          { name: "propose_pitch", arguments: second },
        ],
      },
      { text: "Done." },
    ]);
    await runtime.run(userId, { kind: "pitches" }, "pitches:capped");
    await settleAll(userId);
    expect(requests[0]).toMatch(/earns 1 more pitch at most/);
    expect(requests[1]).toMatch(/earns no more pitches this week/);
    const { results } = await env.DB.prepare("SELECT topic FROM pitches WHERE user_id = ?")
      .bind(userId)
      .all<{ topic: string }>();
    expect(results.map((r) => r.topic)).toEqual(["Backpressure in queue consumers"]);
    // The next day's run has nothing left to write this week, so it asks no model.
    expect((await runtime.run(userId, { kind: "pitches" }, "pitches:capped-2")).reason).toMatch(
      /pitches are written/,
    );
  });

  it("looks at the same material once, until there is something new (#1011)", async () => {
    const { id: userId } = await createUser();
    const { itemId } = await busyWeek(userId);
    const look = async (operation: string, always = false) => {
      const requests = recorded([{ text: "Nothing worth a pitch." }]);
      const receipt = await runtime.run(
        userId,
        always ? { kind: "pitches", always } : { kind: "pitches" },
        operation,
      );
      await settleAll(userId);
      return { asked: requests.length, reason: receipt.reason };
    };
    expect((await look("pitches:same-1")).asked).toBe(1);
    expect(await look("pitches:same-2")).toEqual({
      asked: 0,
      reason: "nothing new since the last look",
    });
    // What may not be published is not new material.
    const marked = await addItem(userId, "Board deck", true);
    await addHighlight(userId, marked, "Revenue fell in the third quarter.");
    expect((await look("pitches:same-3")).asked).toBe(0);
    await addHighlight(userId, itemId, "A sixth lesson on backpressure.");
    expect((await look("pitches:same-4")).asked).toBe(1);
    // "Run now" looks whether or not anything is new.
    expect((await look("pitches:same-5", true)).asked).toBe(1);
  });

  it("is looked for once a day by the schedule", async () => {
    const { id: userId } = await createUser();
    await env.DB.prepare("UPDATE users SET publicist_pitch_at = 0 WHERE id <> ?")
      .bind(userId)
      .run();
    const runs: string[] = [];
    const fake = {
      run: async (id: string, task: { kind: string }, operationId?: string) => {
        if (id === userId) runs.push(`${task.kind}:${operationId}`);
        return { runId: "", status: "skipped" as const };
      },
      ask: async () => ({ answer: "", citations: [], outside: null }),
      follow: async () => null,
      answering: async () => false,
      draft: async () => {
        throw new Error("not expected");
      },
    };
    const at = Date.UTC(2026, 11, 8, 6);
    await publicistSchedule(testEnv, fake, at);
    expect(runs).toEqual(["pitches:pitches:2026-12-08"]);
    // The real run moves the next look a day on.
    await runtime.run(userId, { kind: "pitches" }, "pitches:scheduled");
    const next = await env.DB.prepare("SELECT publicist_pitch_at FROM users WHERE id = ?")
      .bind(userId)
      .first<{ publicist_pitch_at: number }>();
    expect(next?.publicist_pitch_at).toBeGreaterThan(Date.now() + DAY - 60_000);
  });
});

describe("the Librarian's grounding check", () => {
  it("withholds a pitch with an unsupported claim", async () => {
    const { id: userId, cookie } = await createUser();
    await busyWeek(userId);
    const requests = recorded([
      {
        tools: [
          {
            name: "propose_pitch",
            arguments: {
              ...PITCH_ARGS,
              claims: [
                ...PITCH_ARGS.claims,
                {
                  text: "Bounded queues cut cloud bills by 40%.",
                  refs: [{ type: "highlight", id: "@highlight(lesson 2)" }],
                },
              ],
            },
          },
        ],
      },
      { text: "One pitch." },
      {
        tools: [
          {
            name: "record_grounding",
            arguments: {
              verdicts: [
                { claim: 1, supported: true, reason: "The highlight says it." },
                { claim: 2, supported: false, reason: "The highlight gives no figure about cost." },
              ],
            },
          },
        ],
      },
      { text: "Checked." },
    ]);
    await runtime.run(userId, { kind: "pitches" }, "pitches:unsupported");
    await settleAll(userId);
    await drainQueue();
    await settleAll(userId);
    expect(requests[2]).toMatch(/Claim 2: Bounded queues cut cloud bills by 40%/);

    expect((await json("/pitches", cookie, PitchList)).pitches).toEqual([]);
    const row = await env.DB.prepare(
      "SELECT id, state, withheld_reason FROM pitches WHERE user_id = ?",
    )
      .bind(userId)
      .first<{ id: string; state: string; withheld_reason: string }>();
    expect(row?.state).toBe("withheld");
    expect(row?.withheld_reason).toMatch(/claim 2 .*cloud bills.*no figure about cost/);
    expect((await call(`/pitches/${row?.id}`, { cookie })).status).toBe(404);
    expect((await call(`/pitches/${row?.id}/draft`, { cookie, method: "POST" })).status).toBe(404);
    const check = (await json("/activity", cookie, ActivityList)).activities[0];
    expect(check).toMatchObject({ role: "librarian", action: "check_pitch" });
    expect(check?.summary).toMatch(/^Withheld/);
  });

  it("insists on a verdict for every claim", async () => {
    const { id: userId } = await createUser();
    const { highlightIds } = await busyWeek(userId);
    const created = await new PublicistActions(env.DB, userId).createPitch(
      {
        ...PITCH_ARGS,
        format: "x",
        claims: [
          { text: "One.", refs: [{ type: "highlight", id: highlightIds[0] as string }] },
          { text: "Two.", refs: [{ type: "highlight", id: highlightIds[1] as string }] },
        ],
        support: [{ type: "highlight", id: highlightIds[0] as string }],
      },
      "Test.",
    );
    if (!("ok" in created)) throw new Error(created.error);
    const requests = recorded([
      {
        tools: [
          {
            name: "record_grounding",
            arguments: { verdicts: [{ claim: 1, supported: true, reason: "Fine here." }] },
          },
        ],
      },
      { text: "Only one." },
    ]);
    await runtime.run(userId, { kind: "grounding", pitchId: created.id }, "grounding:partial");
    await settleAll(userId);
    expect(requests[1]).toMatch(/give a verdict for claim 2 too/);
    const stored = await new WritingDesk(env.DB, userId).storedPitch(created.id);
    expect(stored?.state).toBe("checking");

    // A check that never finishes is asked again, and after three tries the pitch is withheld.
    const later = Date.now() + CHECK_RETRY_MS + 1000;
    await publicistSchedule(testEnv, runtime, later);
    // Other tests share the database, so look only at this user's messages.
    expect(queued.filter((m) => m.stage === "ground" && m.userId === userId)).toEqual([
      { stage: "ground", userId, pitchId: created.id, check: 2 },
    ]);
    queued.length = 0;
    await env.DB.prepare("UPDATE pitches SET checks = 3 WHERE id = ?").bind(created.id).run();
    await publicistSchedule(testEnv, runtime, later + CHECK_RETRY_MS + 1000);
    expect((await new WritingDesk(env.DB, userId).storedPitch(created.id))?.state).toBe("withheld");
  });
});

describe('"not for publication"', () => {
  it("keeps marked items and Collections out of pitch runs, tools and pitches", async () => {
    const { id: userId, cookie } = await createUser();
    await busyWeek(userId);
    const secret = await addItem(userId, "Employer roadmap memo", true);
    const secretMark = await addHighlight(userId, secret, "Project Falcon ships in March.");
    const work = await addItem(userId, "Internal postmortem");
    await addToCollection(userId, work, true);
    const workMark = await addHighlight(userId, work, "The outage cost us two days of orders.", {
      note: "Never share this.",
    });

    const requests = recorded([
      {
        tools: [
          { name: "read_item", arguments: { itemId: secret } },
          { name: "read_item", arguments: { itemId: work } },
          {
            name: "propose_pitch",
            arguments: {
              ...PITCH_ARGS,
              topic: "What our outage taught us",
              claims: [
                {
                  text: "The outage cost two days.",
                  refs: [{ type: "highlight", id: workMark.highlightId }],
                },
              ],
              support: [{ type: "note", id: workMark.noteId }],
            },
          },
          {
            name: "propose_pitch",
            arguments: {
              ...PITCH_ARGS,
              topic: "Falcon launch",
              claims: [
                {
                  text: "Falcon ships in March.",
                  refs: [{ type: "highlight", id: secretMark.highlightId }],
                },
              ],
              support: [{ type: "highlight", id: secretMark.highlightId }],
            },
          },
        ],
      },
      { text: "Nothing could be pitched." },
    ]);
    await runtime.run(userId, { kind: "pitches" }, "pitches:private");
    await settleAll(userId);
    // The marked material was never shown to the Publicist...
    expect(requests[0]).not.toMatch(/Falcon|outage cost|Never share/);
    // ...its tools refuse it...
    expect(requests[1]).toMatch(
      /No such item, or it is marked "not for publication" or "do not process"/,
    );
    expect(requests[1]).toMatch(/not for publication.*may not be used/);
    expect(requests[1]).not.toMatch(/Falcon ships|two days of orders/);
    // ...and no pitch was written from it.
    const written = await env.DB.prepare("SELECT COUNT(*) AS n FROM pitches WHERE user_id = ?")
      .bind(userId)
      .first<{ n: number }>();
    expect(written?.n).toBe(0);
    expect((await json("/pitches", cookie, PitchList)).pitches).toEqual([]);
  });

  it('keeps "do not process" items out of pitch material and the Publicist\'s tools (#244)', async () => {
    const { id: userId } = await createUser();
    await busyWeek(userId);
    const diary = await addItem(userId, "Private diary");
    await env.DB.prepare("UPDATE items SET do_not_process = 1 WHERE id = ?").bind(diary).run();
    await addHighlight(userId, diary, "Grandmother's recipe for plum dumplings.", {
      note: "Only for family.",
    });
    const requests = recorded([
      {
        tools: [
          { name: "read_item", arguments: { itemId: diary } },
          { name: "search_library", arguments: { query: "plum dumplings" } },
        ],
      },
      { text: "Nothing could be pitched." },
    ]);
    await runtime.run(userId, { kind: "pitches" }, "pitches:do-not-process");
    await settleAll(userId);
    expect(requests[0]).not.toMatch(/plum dumplings|Only for family/);
    expect(requests[1]).toMatch(
      /No such item, or it is marked "not for publication" or "do not process"/,
    );
    expect(requests[1]).not.toMatch(/plum dumplings|Only for family/);
  });

  it("leaves marked material out of the Publicist's search", async () => {
    const { id: userId, cookie } = await createUser();
    const open = await saveAndProcess(
      cookie,
      "https://blog.example/open",
      article("Consensus for everyone", [
        "Raft elects a leader with randomised timeouts, so two candidates rarely split the vote.",
        "A follower that hears nothing from the leader for a while starts an election of its own.",
        "The log is replicated from the leader to the followers and committed by a majority.",
      ]),
    );
    const closed = await saveAndProcess(
      cookie,
      "https://blog.example/closed",
      article("Consensus at work", [
        "Raft elects a leader in our internal control plane, and the lease lasts ten seconds.",
        "We run five replicas in three zones, so a single zone outage keeps a majority.",
        "The control plane stores every customer's placement in the replicated log.",
      ]),
    );
    await addToCollection(userId, closed, true);
    const search = publicistTools({
      env: () => testEnv,
      userId: () => userId,
      run: () => null,
    }).find((t) => t.name === "search_library");
    const result = (await search?.execute(
      { query: "Raft leader" } as never,
      {} as never,
      {} as never,
    )) as {
      output: { text: string }[];
    };
    const ids = (JSON.parse(result.output[0]?.text ?? "[]") as { itemId: string }[]).map(
      (r) => r.itemId,
    );
    expect(ids).toContain(open);
    expect(ids).not.toContain(closed);
  });

  it("hides a pitch, refuses its draft and its check once its material is marked", async () => {
    const { id: userId, cookie } = await createUser();
    const { itemId, highlightIds } = await busyWeek(userId);
    const pitchId = await shownPitch(userId, { highlightId: highlightIds[0] as string });
    expect((await json("/pitches", cookie, PitchList)).pitches.map((p) => p.id)).toEqual([pitchId]);

    const collectionId = await addToCollection(userId, itemId, false);
    // The owner marks the Collection "not for publication" through the API.
    const marked = await call(`/collections/${collectionId}`, {
      method: "PATCH",
      cookie,
      body: JSON.stringify({ notForPublication: true }),
    });
    expect(marked.status).toBe(200);
    expect((await json("/pitches", cookie, PitchList)).pitches).toEqual([]);
    expect((await call(`/pitches/${pitchId}/draft`, { method: "POST", cookie })).status).toBe(404);

    // A pitch waiting for its check is withheld without asking the model.
    const pending = await new PublicistActions(env.DB, userId).createPitch(
      {
        ...PITCH_ARGS,
        format: "x",
        topic: "Something else",
        claims: [{ text: "Claim.", refs: [{ type: "highlight", id: highlightIds[1] as string }] }],
        support: [{ type: "highlight", id: highlightIds[1] as string }],
      },
      "Test.",
    );
    if (!("ok" in pending)) throw new Error(pending.error);
    const requests = recorded([{ text: "must not be asked" }]);
    await runtime.run(userId, { kind: "grounding", pitchId: pending.id }, "grounding:private");
    expect(requests).toEqual([]);
    const stored = await new WritingDesk(env.DB, userId).storedPitch(pending.id);
    expect(stored?.state).toBe("withheld");
    expect(stored?.withheldReason).toMatch(/not for publication/);
  });

  it("withholds a pitch whose item is marked do not process before its check (#244)", async () => {
    const { id: userId } = await createUser();
    const { itemId, highlightIds } = await busyWeek(userId);
    const pending = await new PublicistActions(env.DB, userId).createPitch(
      {
        ...PITCH_ARGS,
        format: "x",
        claims: [{ text: "Claim.", refs: [{ type: "highlight", id: highlightIds[0] as string }] }],
        support: [{ type: "highlight", id: highlightIds[0] as string }],
      },
      "Test.",
    );
    if (!("ok" in pending)) throw new Error(pending.error);
    await env.DB.prepare("UPDATE items SET do_not_process = 1 WHERE id = ?").bind(itemId).run();
    const requests = recorded([{ text: "must not be asked" }]);
    await runtime.run(userId, { kind: "grounding", pitchId: pending.id }, "grounding:dnp");
    expect(requests).toEqual([]);
    const stored = await new WritingDesk(env.DB, userId).storedPitch(pending.id);
    expect(stored?.state).toBe("withheld");
    expect(stored?.withheldReason).toMatch(/do not process/);
  });

  it("keeps marked material out of drafts", async () => {
    const { id: userId, cookie } = await createUser();
    const { highlightIds } = await busyWeek(userId);
    const secret = await addItem(userId, "Board deck", true);
    const secretMark = await addHighlight(userId, secret, "Revenue fell 12% in Q3.");
    const pitchId = await shownPitch(userId, { highlightId: highlightIds[0] as string });
    const requests = recorded([
      {
        tools: [
          {
            name: "write_draft",
            arguments: {
              title: "Bounded queues",
              body: `Slow consumers need bounded queues [highlight:${highlightIds[0]}]. Revenue fell 12% [highlight:${secretMark.highlightId}].`,
            },
          },
        ],
      },
      {
        tools: [
          {
            name: "write_draft",
            arguments: {
              title: "Bounded queues",
              body: `Slow consumers need bounded queues [highlight:${highlightIds[0]}].\n\nYour take: where did this bite you?`,
            },
          },
        ],
      },
      { text: "Saved." },
    ]);
    const draft = await json(`/pitches/${pitchId}/draft`, cookie, Draft, { method: "POST" });
    expect(requests[1]).toMatch(/marked "not for publication".*may not be used/);
    expect(draft.body).not.toMatch(/Revenue|12%/);
    expect(draft.citations.map((c) => c.id)).toEqual([highlightIds[0]]);

    // An owner's own edit citing marked material cannot be marked published.
    await json(`/drafts/${draft.id}`, cookie, Draft, {
      method: "PATCH",
      body: JSON.stringify({ body: `${draft.body}\n\nAnd [highlight:${secretMark.highlightId}].` }),
    });
    const edited = await json(`/drafts/${draft.id}`, cookie, Draft);
    // One written on the version before is not put over it (decision 1115).
    const late = await call(`/drafts/${draft.id}`, {
      method: "PATCH",
      cookie,
      body: JSON.stringify({ body: "Written on a train.", basedOn: draft.updatedAt }),
    });
    expect(late.status).toBe(409);
    expect((await json(`/drafts/${draft.id}`, cookie, Draft)).body).toBe(edited.body);
    const seen = await json(`/drafts/${draft.id}`, cookie, Draft, {
      method: "PATCH",
      body: JSON.stringify({ title: "Bounded queues, again", basedOn: edited.updatedAt }),
    });
    expect(seen.updatedAt).toBeGreaterThan(edited.updatedAt);
    expect(edited.citations.find((c) => c.id === secretMark.highlightId)?.publishable).toBe(false);
    const refused = await call(`/drafts/${draft.id}/publish`, {
      method: "POST",
      cookie,
      body: JSON.stringify({ url: "https://www.linkedin.com/posts/owner-1" }),
    });
    expect(refused.status).toBe(409);
    expect(
      ((await refused.json()) as { citations: { id: string }[] }).citations.map((c) => c.id),
    ).toEqual([secretMark.highlightId]);
  });
});

describe("starter drafts", () => {
  it("are written only on request, in the pitch's format, each claim linked to its source", async () => {
    const { id: userId, cookie } = await createUser();
    const { itemId, highlightIds } = await busyWeek(userId);
    const { noteId } = await addHighlight(
      userId,
      itemId,
      "Unbounded retries are a denial of service you run on yourself.",
      {
        note: "I think every team learns this the hard way.",
      },
    );
    const pitchId = await shownPitch(
      userId,
      { highlightId: highlightIds[0] as string, noteId },
      { format: "x" },
    );
    const pitch = await json(`/pitches/${pitchId}`, cookie, Pitch);
    expect(pitch.draftId).toBeNull();
    expect((await json("/drafts", cookie, DraftList)).drafts).toEqual([]);

    const long = "Slow consumers need bounded queues. ".repeat(10);
    const requests = recorded([
      // Too long for one post: refused, and the Publicist fixes it.
      {
        tools: [
          {
            name: "write_draft",
            arguments: { title: "Thread", body: `${long}[highlight:${highlightIds[0]}]` },
          },
        ],
      },
      {
        tools: [
          {
            name: "write_draft",
            arguments: {
              title: "Bounded queues, a thread",
              body: `Slow consumers need bounded queues [highlight:${highlightIds[0]}].\n---\nEvery team learns this the hard way [note:${noteId}].\n---\nYour take: what bit you first?`,
            },
          },
        ],
      },
      { text: "Saved the draft." },
    ]);
    const response = await call(`/pitches/${pitchId}/draft`, { method: "POST", cookie });
    expect(response.status).toBe(201);
    const draft = Draft.parse(await response.json());
    expect(requests[0]).toMatch(/The owner asked for a starter draft/);
    expect(requests[0]).toMatch(/An X post or thread: posts separated by a line holding only ---/);
    expect(requests[1]).toMatch(/post 1 is longer than 280 characters/);
    expect(draft).toMatchObject({
      pitchId,
      format: "x",
      topic: "Backpressure and bounded queues",
      publishedAt: null,
    });
    expect(draft.citations).toEqual([
      expect.objectContaining({
        type: "highlight",
        id: highlightIds[0],
        itemId,
        title: "Queues at scale",
        url: `https://example.com/${itemId}`,
        quote: "Backpressure lesson 1: slow consumers need bounded queues.",
        owner: false,
        publishable: true,
      }),
      expect.objectContaining({
        type: "note",
        id: noteId,
        owner: true,
        note: "I think every team learns this the hard way.",
      }),
    ]);
    expect((await json(`/pitches/${pitchId}`, cookie, Pitch)).state).toBe("drafted");
    // Asking again returns the same draft without another run.
    const again = await json(`/pitches/${pitchId}/draft`, cookie, Draft, { method: "POST" });
    expect(again.id).toBe(draft.id);
    const log = (await json("/activity", cookie, ActivityList)).activities;
    expect(log[0]).toMatchObject({ role: "publicist", action: "write_draft", targetId: draft.id });
  });

  it("are written once when the owner asks twice at the same time (#257)", async () => {
    const { id: userId, cookie } = await createUser();
    const { highlightIds } = await busyWeek(userId);
    const pitchId = await shownPitch(userId, { highlightId: highlightIds[0] as string });
    recorded([
      {
        tools: [
          {
            name: "write_draft",
            arguments: {
              title: "Bounded queues",
              body: `Slow consumers need bounded queues [highlight:${highlightIds[0]}].`,
            },
          },
        ],
      },
      { text: "Saved the draft." },
    ]);
    const [first, second] = await Promise.all([
      json(`/pitches/${pitchId}/draft`, cookie, Draft, { method: "POST" }),
      json(`/pitches/${pitchId}/draft`, cookie, Draft, { method: "POST" }),
    ]);
    expect(second.id).toBe(first.id);
    const runs = await librarian(userId).runs();
    expect(runs.filter((r) => r.kind === "draft")).toHaveLength(1);
  });

  it("quote only what the source says, and cite every figure (#1012)", async () => {
    const { id: userId } = await createUser();
    const { itemId, highlightIds } = await busyWeek(userId);
    const mark = `[highlight:${highlightIds[0]}]`;
    const sources = new Map([[`item:${itemId}`, { title: "Queues at scale" }]]);
    const problem = (body: string) => draftProblem(env.DB, userId, body, sources);
    for (const fine of [
      `It is plain: “slow consumers need bounded queues” ${mark}.`,
      `“Queues at scale” is worth an hour [item:${itemId}].`,
      `Latency fell by 40% ${mark}.`,
      "## Lessons from 2026",
      'Your take: did "everything fall over at once" in 2026?',
      `We call it the "slow lane" and move on.`,
      `Slow consumers need a bound ${mark}. The rest follows.`,
    ])
      expect(await problem(fine), fine).toBeNull();
    expect(await problem(`He said “slow consumers must be switched off” ${mark}.`)).toMatch(
      /not in what it cites, word for word/,
    );
    expect(await problem("As they say, “slow consumers need bounded queues”.")).toMatch(
      /cites nothing/,
    );
    expect(await problem(`A bound helps ${mark}. Latency fell by 40%.`)).toMatch(/cites nothing/);
  });

  it("are read from the whole of an article, a part at a time (#1012)", async () => {
    const { id: userId } = await createUser();
    const itemId = await addItem(userId, "A long essay");
    const words = `${"Filler words here. ".repeat(500)}The last line matters.`;
    await env.DB.prepare(
      `INSERT INTO contents (id, user_id, item_id, blocks, extractor_name, extractor_version, quality, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'test', '1', 1, 1, 1)`,
    )
      .bind(
        newId(),
        userId,
        itemId,
        JSON.stringify([{ type: "paragraph", content: [{ text: words }] }]),
      )
      .run();
    const tools = publicistTools({ env: () => testEnv, userId: () => userId, run: () => null });
    const read = async (offset?: number) => {
      const result = (await tools
        .find((t) => t.name === "read_item")
        ?.execute({ itemId, offset } as never, {} as never, {} as never)) as {
        output: { text: string }[];
      };
      return JSON.parse(result.output[0]?.text ?? "{}") as {
        text: string;
        nextOffset?: number;
        textLength?: number;
      };
    };
    const first = await read();
    expect(first.textLength).toBe(words.length);
    const second = await read(first.nextOffset);
    expect(first.text + second.text).toBe(words);
    expect(second.nextOffset).toBeUndefined();
  });

  it("start a long-form article with an outline", async () => {
    const { id: userId, cookie } = await createUser();
    const { highlightIds } = await busyWeek(userId);
    const pitchId = await shownPitch(
      userId,
      { highlightId: highlightIds[0] as string },
      { format: "article" },
    );
    const requests = recorded([
      {
        tools: [
          {
            name: "write_draft",
            arguments: {
              title: "Backpressure for the rest of us",
              body: `# Backpressure for the rest of us\n\n## The problem\n- Slow consumers need bounded queues [highlight:${highlightIds[0]}]\n\n## Your take\n- Your take: what changed when you added a bound?`,
            },
          },
        ],
      },
      { text: "Outline saved." },
    ]);
    const draft = await json(`/pitches/${pitchId}/draft`, cookie, Draft, { method: "POST" });
    expect(requests[0]).toMatch(/outline first/);
    expect(draft.format).toBe("article");
    expect(draft.body).toMatch(/^# Backpressure/);
  });

  it("are not written when the allowance is used up", async () => {
    const { id: userId, cookie } = await createUser();
    const { highlightIds } = await busyWeek(userId);
    const pitchId = await shownPitch(userId, { highlightId: highlightIds[0] as string });
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET monthly_budget_micro_eur = 1000000 WHERE id = ?").bind(
        userId,
      ),
      env.DB.prepare(
        "INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at) VALUES (?, ?, 'relate', 'optional', 0, 0, 1000000, ?)",
      ).bind(newId(), userId, Date.now()),
    ]);
    expect((await call(`/pitches/${pitchId}/draft`, { method: "POST", cookie })).status).toBe(429);
    // Pitching is discovery: it stops at 80% (here, 100%).
    expect((await runtime.run(userId, { kind: "pitches" }, "pitches:budget")).reason).toBe(
      "fair use: pitches wait",
    );
  });
});

describe("the Writing desk", () => {
  it("lets the owner edit, copy out, publish with a link; published topics are not pitched again", async () => {
    const { id: userId, cookie } = await createUser();
    const { highlightIds } = await busyWeek(userId);
    const pitchId = await shownPitch(userId, { highlightId: highlightIds[0] as string });
    recorded([
      {
        tools: [
          {
            name: "write_draft",
            arguments: {
              title: "Bounded queues",
              body: `Slow consumers need bounded queues [highlight:${highlightIds[0]}].`,
            },
          },
        ],
      },
      { text: "Saved." },
    ]);
    const draft = await json(`/pitches/${pitchId}/draft`, cookie, Draft, { method: "POST" });

    const edited = await json(`/drafts/${draft.id}`, cookie, Draft, {
      method: "PATCH",
      body: JSON.stringify({
        title: "Why I bound every queue",
        body: `${draft.body}\n\nI learned it the hard way, twice.`,
      }),
    });
    expect(edited.title).toBe("Why I bound every queue");
    expect(edited.body).toMatch(/twice\.$/);

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const published = await json(`/drafts/${draft.id}/publish`, cookie, Draft, {
      method: "POST",
      body: JSON.stringify({ url: "https://www.linkedin.com/posts/owner-bounded-queues" }),
    });
    // Marking published records the owner's link; nothing is sent anywhere.
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(published.publishedUrl).toBe("https://www.linkedin.com/posts/owner-bounded-queues");
    expect(published.publishedAt).toBeGreaterThan(0);
    expect((await json(`/pitches/${pitchId}`, cookie, Pitch)).state).toBe("published");
    expect((await json("/drafts", cookie, DraftList)).drafts[0]?.publishedUrl).toBe(
      "https://www.linkedin.com/posts/owner-bounded-queues",
    );

    // A new week of reading on the same subject: the published topic is in the Publicist's
    // context, and pitching it again is refused.
    await busyWeek(userId, "More on queues");
    const requests = recorded([
      {
        tools: [
          {
            name: "propose_pitch",
            arguments: { ...PITCH_ARGS, topic: "Bounded queues and backpressure" },
          },
        ],
      },
      { text: "Nothing new." },
    ]);
    await env.DB.prepare("UPDATE pitches SET created_at = ? WHERE id = ?")
      .bind(Date.now() - 8 * DAY, pitchId)
      .run();
    await runtime.run(userId, { kind: "pitches" }, "pitches:after-publishing");
    await settleAll(userId);
    expect(requests[0]).toMatch(/<published_topics>\n- Backpressure and bounded queues/);
    expect(requests[1]).toMatch(/already published on “Backpressure and bounded queues”/);
    expect(sameTopic("Bounded queues and backpressure", "Backpressure and bounded queues")).toBe(
      true,
    );
    expect(sameTopic("Retry storms", "Backpressure and bounded queues")).toBe(false);

    // Taking "published" back keeps the draft.
    const unpublished = await json(`/drafts/${draft.id}/publish`, cookie, Draft, {
      method: "DELETE",
    });
    expect(unpublished.publishedAt).toBeNull();
    expect((await json(`/pitches/${pitchId}`, cookie, Pitch)).state).toBe("drafted");
  });

  it("holds the owner's own drafts and lets pitches be dismissed", async () => {
    const { id: userId, cookie } = await createUser();
    const { highlightIds } = await busyWeek(userId);
    const own = await json("/drafts", cookie, Draft, {
      method: "POST",
      body: JSON.stringify({ format: "article", title: "Notes toward an essay", body: "" }),
    });
    expect(own).toMatchObject({ pitchId: null, topic: "Notes toward an essay", citations: [] });
    const pitchId = await shownPitch(userId, { highlightId: highlightIds[0] as string });
    const dismissed = await json(`/pitches/${pitchId}/dismiss`, cookie, Pitch, { method: "POST" });
    expect(dismissed.state).toBe("dismissed");
    expect((await json("/pitches", cookie, PitchList)).pitches).toEqual([]);
    expect((await call(`/drafts/${own.id}`, { method: "DELETE", cookie })).status).toBe(204);
    expect((await json("/drafts", cookie, DraftList)).drafts).toEqual([]);
    // Drafts and pitches are in the change log for sync.
    const changes = (await (await call("/changes?cursor=0", { cookie })).json()) as {
      changes: { entity: string }[];
    };
    expect(changes.changes.some((c) => c.entity === "draft")).toBe(true);
    expect(changes.changes.some((c) => c.entity === "pitch")).toBe(true);
  });

  it("undoes every Publicist action and the Librarian's check", async () => {
    const { id: userId, cookie } = await createUser();
    const { highlightIds } = await busyWeek(userId);
    const pitchId = await shownPitch(userId, { highlightId: highlightIds[0] as string });
    recorded([
      {
        tools: [
          {
            name: "write_draft",
            arguments: { title: "Draft", body: `Bounded queues [highlight:${highlightIds[0]}].` },
          },
        ],
      },
      { text: "Saved." },
    ]);
    const draft = await json(`/pitches/${pitchId}/draft`, cookie, Draft, { method: "POST" });
    const log = (await json("/activity", cookie, ActivityList)).activities;
    const byAction = (action: string) => log.find((a) => a.action === action) as Activity;

    await json(`/activity/${byAction("write_draft").id}/undo`, cookie, Activity, {
      method: "POST",
    });
    expect((await call(`/drafts/${draft.id}`, { cookie })).status).toBe(404);
    expect((await json(`/pitches/${pitchId}`, cookie, Pitch)).state).toBe("ready");

    await json(`/activity/${byAction("check_pitch").id}/undo`, cookie, Activity, {
      method: "POST",
    });
    expect((await new WritingDesk(env.DB, userId).storedPitch(pitchId))?.state).toBe("checking");
    expect((await json("/pitches", cookie, PitchList)).pitches).toEqual([]);

    await json(`/activity/${byAction("propose_pitch").id}/undo`, cookie, Activity, {
      method: "POST",
    });
    expect(await new WritingDesk(env.DB, userId).storedPitch(pitchId)).toBeNull();
    const row = await env.DB.prepare("SELECT deleted_at FROM pitches WHERE id = ?")
      .bind(pitchId)
      .first<{ deleted_at: number }>();
    expect(row?.deleted_at).toBeGreaterThan(0); // soft-deleted, never removed
  });

  it("has a Publicist section in Membership that every run reads", async () => {
    const { id: userId, cookie } = await createUser();
    await busyWeek(userId);
    const membership = await json("/membership", cookie, Membership, {
      method: "PATCH",
      body: JSON.stringify({
        settings: {
          publicist: { formats: ["x"], pitchesPerWeek: 2, notes: "Write for engineers, no hype." },
        },
      }),
    });
    expect(membership.settings.publicist).toEqual({
      formats: ["x"],
      pitchesPerWeek: 2,
      notes: "Write for engineers, no hype.",
    });
    const requests = recorded([
      { tools: [{ name: "propose_pitch", arguments: PITCH_ARGS }] },
      { text: "Done." },
    ]);
    await runtime.run(userId, { kind: "pitches" }, "pitches:membership");
    await settleAll(userId);
    expect(requests[0]).toMatch(
      /Formats allowed: x \(X post or thread\)\nNotes to the Publicist: Write for engineers, no hype\./,
    );
    expect(requests[1]).toMatch(/does not want LinkedIn post pitches/);
  });
});

describe("nothing can post to an external platform", () => {
  it("has no tool that posts, publishes, shares or sends", () => {
    const host = { env: () => testEnv, userId: () => "nobody", run: () => null };
    const names = [...publicistTools(host), ...groundingTools(host)].map((t) => t.name);
    expect(names.sort()).toEqual(
      [
        "propose_pitch",
        "read_item",
        "read_item",
        "record_grounding",
        "search_library",
        "write_draft",
      ].sort(),
    );
    for (const name of names)
      expect(name).not.toMatch(/post|publish|share|send|tweet|upload|email/);
    // The Librarian's only "posts" write to the owner's own Bulletin: a card.
    const librarianHost = {
      env: () => testEnv,
      userId: () => "nobody",
      run: () => null,
      notes: memoryRunNotes(),
    };
    const librarian = [...librarianTools(librarianHost), ...cardTools(librarianHost)].map(
      (t) => t.name,
    );
    expect(librarian.filter((n) => /post|publish|share|send|tweet|upload|email/.test(n))).toEqual([
      "post_card",
    ]);
  });

  it("reaches the network only to read pages, files and feeds", () => {
    const sources: Record<string, string> = import.meta.glob(
      [
        "../src/**/*.ts",
        "../../../packages/*/src/**/*.ts",
        "!../../../packages/*/src/**/*.test.ts",
      ],
      { query: "?raw", import: "default", eager: true },
    );
    expect(Object.keys(sources).length).toBeGreaterThan(40);
    const platforms =
      /api\.(twitter|x|linkedin)\.com|upload\.twitter\.com|graph\.facebook\.com|api\.bsky|mastodon|\/statuses\b|\/ugcPosts|\/rest\/posts|medium\.com\/v1|api\.threads/i;
    const callers: string[] = [];
    for (const [file, text] of Object.entries(sources)) {
      // The X API reader (decision 666) is the one file that names X's API: it reads posts, and its
      // only other request starts a compliance check (below). It lives in the integrations
      // gateway (decision 844), whose own boundary test keeps X's API to that directory.
      // The extractor's embeds.ts names Mastodon to know its embedded posts in a page (decision
      // 1061). It names no other platform's API, and it can make no request.
      if (/\/extractor\/src\/embeds\.ts$/.test(file)) {
        expect(text.replace(/mastodon|\/statuses\b/gi, ""), file).not.toMatch(platforms);
        expect(text, file).not.toMatch(/fetch|XMLHttpRequest|WebSocket|sendBeacon|https?:\/\/api/i);
      } else if (/\/src\/integrations\/posts\.ts$/.test(file)) {
        // Reads a saved link's post from Bluesky or its Mastodon server (decision 1639), without an
        // account or a key, and names no other platform.
        expect(text.replace(/mastodon|api\.bsky|\/statuses\b/gi, ""), file).not.toMatch(platforms);
        expect(text, file).not.toMatch(/method:|Authorization|createRecord|createSession/);
      } else if (!/\/src\/integrations\/x-api\.ts$/.test(file))
        expect(text, file).not.toMatch(platforms);
      // Every outbound request is a read: no method other than GET or HEAD is ever named.
      if (/\bfetch\(|\.fetch\(|fetchImpl\b/.test(text))
        callers.push(file.replace(/^.*\/(src\/)/, "$1"));
      // Web Push posts only to the push service of the owner's own browser, at the address that
      // browser gave, which must be a known push service (decision 528): a notification to the
      // owner, never a post anywhere. That one POST, in sendPush, is the only exception.
      // The iPhone app's is the same notification through Apple's push service (decision 1116): one
      // POST, in sendToApp, to a device the owner put on the list, at Apple's address alone.
      // X's batch compliance (decision 668) creates a job at X that checks the posts the library
      // keeps (one POST, in createComplianceJob) and uploads their IDs to the address X gives (one
      // PUT): it removes copies, and never posts anything.
      // Signing in with Google (decision 816) exchanges the code a browser came back with for who
      // it was: one POST, to Google's token endpoint, in redeem. It carries the code and the
      // client's secret, and nothing of a library.
      const allowed = /\/src\/(web-push|apple-push|integrations\/x-api|google)\.ts$/.test(file)
        ? ["POST"]
        : /\/src\/integrations\/x-compliance\.ts$/.test(file)
          ? ["PUT"]
          : [];
      const posts = [...text.matchAll(/method:\s*"([A-Z]+)"/g)].filter(
        ([, method]) => !["GET", "HEAD"].includes(method as string),
      );
      expect(
        posts.map(([, m]) => m),
        `${file} sends a request that is not a read`,
      ).toEqual(allowed);
      if (/web-push\.ts$/.test(file))
        expect(text, file).toMatch(/export async function sendPush[\s\S]*method:\s*"POST"/);
      if (/apple-push\.ts$/.test(file))
        expect(text, file).toMatch(/export async function sendToApp[\s\S]*method:\s*"POST"/);
      if (/x-api\.ts$/.test(file))
        expect(text, file).toMatch(
          /async createComplianceJob\(\)[^{]*\{\s*const response = await reach\(\s*this\.fetchImpl,\s*`\$\{API\}\/compliance\/jobs`,\s*\{\s*method:\s*"POST"/,
        );
      if (/\/src\/google\.ts$/.test(file))
        expect(text, file).toMatch(
          /export async function redeem[\s\S]*network\(\(await discover\(\)\)\.token, \{\s*method:\s*"POST"/,
        );
      if (/x-compliance\.ts$/.test(file))
        expect(text, file).toMatch(/fetchImpl\(created\.upload_url, \{\s*method:\s*"PUT"/);
    }
    // The agent roles and the Writing desk never touch the network.
    for (const file of Object.keys(sources).filter((f) =>
      /\/(agent\/[a-z-]+|publicist)\.ts$/.test(f),
    ))
      expect(sources[file], file).not.toMatch(/\bfetch\(|fetchImpl|connect\(/);
    expect(callers.length).toBeGreaterThan(0);
  });
});
