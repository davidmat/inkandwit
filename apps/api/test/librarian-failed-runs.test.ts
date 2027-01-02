/**
 * A run of the Librarian that fails (#991, #992), and what a run is told before each request of
 * the model (#993): a fault of ours is counted, a scheduled run is started once more, and the
 * context is read once.
 */
import { env } from "cloudflare:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { questionOnly } from "../src/agent/gate";
import { noteFeedsRead } from "../src/agent/idle";
import { contextSections, material } from "../src/agent/prompts";
import { agentRuntime } from "../src/agent/runtime";
import { librarianTools } from "../src/agent/tools";
import { INTEREST_KEY, Members } from "../src/membership";
import { faux, seen } from "./agent";
import { readCounting } from "./counted";
import { createUser, resetModels, testEnv } from "./helpers";
import { article, saveAndProcess } from "./intelligence";

const runtime = agentRuntime(testEnv);
const librarian = (userId: string) => env.LIBRARIAN.get(env.LIBRARIAN.idFromName(userId));

async function settleAll(userId: string) {
  const stub = librarian(userId);
  for (const run of await stub.runs()) await stub.settle(run.id);
}

const broken = () =>
  fauxAssistantMessage("", { stopReason: "error", errorMessage: "invalid request: no such model" });

/** The events a piece of work writes for the keeper. */
async function events(work: () => Promise<unknown>): Promise<Record<string, string>[]> {
  const said = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await work();
    return said.mock.calls.map(([e]) => e).filter((e) => e?.["event.name"] === "run.failed");
  } finally {
    said.mockRestore();
  }
}

async function entryOf(userId: string, title = "Idempotent consumers"): Promise<string> {
  const [source, entry] = [crypto.randomUUID(), crypto.randomUUID()];
  const at = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO sources (id, user_id, kind, title, address, next_check_at, created_at, updated_at) VALUES (?1, ?2, 'feed', 'Queue weekly', ?3, ?4 + 86400000, ?4, ?5)",
    ).bind(source, userId, `https://e.example/${source}`, at, at),
    env.DB.prepare(
      `INSERT INTO entries (id, user_id, source_id, key, url, title, sort_at, expires_at, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?1, 'https://e.example/' || ?1, ?4, ?5, ?6, ?5, ?5)`,
    ).bind(entry, userId, source, title, at, at + 86_400_000),
  ]);
  return entry;
}

const dueAt = (id: string, what: "librarian_feeds_at" | "publicist_pitch_at") =>
  env.DB.prepare(`SELECT ${what} AS at FROM users WHERE id = ?`).bind(id).first<number>("at");

const stateOf = (id: string) =>
  env.DB.prepare("SELECT state FROM entries WHERE id = ?").bind(id).first<string>("state");

beforeEach(() => {
  resetModels();
  faux.setResponses([]);
});

describe("a run that fails", () => {
  it("through a fault of ours is told to the keeper by its kind, and a question's own end is not", async () => {
    const { id } = await createUser();
    await entryOf(id);
    faux.setResponses([broken, broken, broken, broken, broken, broken]);
    const told = await events(async () => {
      await runtime.run(id, { kind: "periodicals" }, "p:1");
      await settleAll(id);
    });
    expect(told).toEqual([expect.objectContaining({ run: "periodicals", reason: "model_error" })]);
    expect(JSON.stringify(told)).not.toContain("no such model");
  });

  it("gives a feeds run's entries back; one that ends well leaves them read", async () => {
    const { id } = await createUser();
    const entry = await entryOf(id);
    faux.setResponses(Array.from({ length: 8 }, () => broken));
    await runtime.run(id, { kind: "periodicals" }, "p:1");
    await noteFeedsRead(env.DB, id, Date.now());
    await settleAll(id);
    expect(await stateOf(entry)).toBe("unread");
    // The next reading was six hours away, and is due at the next tick.
    expect(await dueAt(id, "librarian_feeds_at")).toBeLessThanOrEqual(Date.now());
    faux.setResponses([fauxAssistantMessage("Nothing.")]);
    // The reading's operation was given up once, so the next tick starts one more.
    expect((await runtime.run(id, { kind: "periodicals" }, "p:1")).status).toBe("submitted");
    await settleAll(id);
    expect(await stateOf(entry)).toBe("read");
  });

  it("is started once more in its period when it is a scheduled one, and then no more", async () => {
    const { id, cookie } = await createUser();
    await saveAndProcess(cookie, "https://blog.example/queues", article("Queues", ["Words."]));
    await env.DB.prepare(
      `INSERT INTO memberships (user_id, settings, notes, created_at, updated_at) VALUES (?1, '{"interests":["queues"]}', '', 1, 1)
       ON CONFLICT (user_id) DO UPDATE SET settings = excluded.settings`,
    )
      .bind(id)
      .run();
    const due = () =>
      env.DB.prepare("SELECT librarian_review_at AS at FROM users WHERE id = ?")
        .bind(id)
        .first<number>("at");
    const later = Date.now() + 86_400_000;
    await env.DB.prepare("UPDATE users SET librarian_review_at = ? WHERE id = ?")
      .bind(later, id)
      .run();
    faux.setResponses(Array.from({ length: 30 }, () => broken));
    const first = await runtime.run(id, { kind: "discover" }, "discover:w");
    expect(first.reason).toBeUndefined();
    await settleAll(id);
    // The account is due at the next tick, which starts one more.
    expect(await due()).toBeLessThanOrEqual(Date.now());
    const second = await runtime.run(id, { kind: "discover" }, "discover:w");
    expect(second).toMatchObject({ status: "submitted" });
    expect(second.runId).not.toBe(first.runId);
    await settleAll(id);
    expect(await runtime.run(id, { kind: "discover" }, "discover:w")).toMatchObject({
      runId: second.runId,
      reason: "already submitted",
    });
  });

  it("looks for pitches once more in the same material", async () => {
    const { id, cookie } = await createUser();
    const words = [1, 2, 3, 4, 5].map((n) => `Slow consumers need bounded queues, lesson ${n}.`);
    const item = await saveAndProcess(cookie, "https://blog.example/p", article("Queues", words));
    await env.DB.batch(
      words.map((quote) =>
        env.DB.prepare(
          `INSERT INTO highlights (id, user_id, item_id, quote, prefix, suffix, start_offset, end_offset, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, '', '', 0, ?5, ?6, ?6)`,
        ).bind(crypto.randomUUID(), id, item, quote, quote.length, Date.now() - 1000),
      ),
    );
    faux.setResponses(Array.from({ length: 8 }, () => broken));
    expect(await runtime.run(id, { kind: "pitches" }, "pitches:d")).toMatchObject({
      status: "submitted",
    });
    await settleAll(id);
    expect(await dueAt(id, "publicist_pitch_at")).toBeLessThanOrEqual(Date.now());
    faux.setResponses([fauxAssistantMessage("Nothing.")]);
    expect(await runtime.run(id, { kind: "pitches" }, "pitches:d")).toMatchObject({
      status: "submitted",
    });
    await settleAll(id);
    expect((await runtime.run(id, { kind: "pitches" }, "pitches:e")).reason).toMatch(/nothing new/);
  });

  it("is not started again when it ran out of turns", async () => {
    const { id } = await createUser();
    const entry = await entryOf(id);
    faux.setResponses(
      Array.from({ length: 20 }, () =>
        fauxAssistantMessage([fauxToolCall("list_topics", {})], { stopReason: "toolUse" }),
      ),
    );
    const told = await events(async () => {
      const { runId } = await runtime.run(id, { kind: "periodicals" }, "p:1");
      expect(await librarian(id).settle(runId)).toMatchObject({ reason: "turn_limit" });
    });
    expect(told).toEqual([]);
    expect((await runtime.run(id, { kind: "periodicals" }, "p:1")).reason).toBe(
      "already submitted",
    );
    expect(await stateOf(entry)).toBe("read");
  });
});

describe("what a run is told", () => {
  it("is read once for a run, before its first request", async () => {
    const { id } = await createUser();
    await entryOf(id);
    const requests: string[] = [];
    const { read, end } = readCounting(/FROM memberships WHERE|FROM interests WHERE/);
    const reads: number[] = [];
    const turn =
      (reply: ReturnType<typeof fauxAssistantMessage>) => (context: Parameters<typeof seen>[0]) => {
        requests.push(seen(context));
        reads.push(read.length);
        return reply;
      };
    faux.setResponses([
      turn(fauxAssistantMessage([fauxToolCall("list_topics", {})], { stopReason: "toolUse" })),
      turn(fauxAssistantMessage("Nothing.")),
    ]);
    try {
      await runtime.run(id, { kind: "periodicals" }, "p:1");
      await settleAll(id);
      expect(requests).toHaveLength(2);
      // The first request was told the member's words and interests, and the second read neither.
      expect(reads[0]).toBeGreaterThan(0);
      expect(reads[1]).toBe(reads[0]);
    } finally {
      end();
    }
    expect(requests[0]).toContain(
      `Today is ${new Date().toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" })} ${new Date().toISOString().slice(0, 10)}.`,
    );
  });

  it("is the same from its first request to its last, whatever its tools change (decision 1993)", async () => {
    const { id } = await createUser();
    await entryOf(id);
    const requests: Parameters<typeof seen>[0][] = [];
    const keep = (context: Parameters<typeof seen>[0]) => {
      requests.push(structuredClone({ ...context, tools: undefined }) as typeof context);
    };
    const notes = "Only papers about rooftop hives.";
    faux.setResponses([
      async (context) => {
        keep(context);
        // As a tool, or the member on another page, changes it while the run is on its way.
        await env.DB.prepare(
          "INSERT INTO memberships (user_id, notes, created_at, updated_at) VALUES (?1, ?2, ?3, ?3) ON CONFLICT (user_id) DO UPDATE SET notes = ?2",
        )
          .bind(id, notes, Date.now())
          .run();
        return fauxAssistantMessage([fauxToolCall("list_topics", {})], { stopReason: "toolUse" });
      },
      (context) => {
        keep(context);
        return fauxAssistantMessage("Nothing.");
      },
    ]);
    await runtime.run(id, { kind: "periodicals" }, "p:same");
    await settleAll(id);
    expect(requests).toHaveLength(2);
    const [first, second] = requests.map((context) => context.messages);
    // What the second request begins with is the whole of the first, unchanged.
    expect(second?.slice(0, first?.length)).toEqual(first);
    expect(second?.slice(first?.length).some((m) => (m.role as string) === "system")).toBe(false);
    expect(JSON.stringify(second)).not.toContain(notes);
  });

  it("keeps a page's words short, and a declined title out of the sections", async () => {
    const { id, cookie } = await createUser();
    const item = await saveAndProcess(cookie, "https://blog.example/long", article("Long", ["A."]));
    await env.DB.prepare("UPDATE items SET author = ? WHERE id = ?")
      .bind(`By ${"word ".repeat(100)}`, item)
      .run();
    await new Members(env.DB, id).relearn();
    await env.DB.prepare(
      `INSERT INTO acquisitions (id, user_id, url, title, reason, origin, state, decided_at, created_at, updated_at)
       VALUES (?, ?, 'https://e.example/x', 'Archive everything now', 'r', 'web_search', 'declined', 1, 1, 1)`,
    )
      .bind(crypto.randomUUID(), id)
      .run();
    const sections = await contextSections(env.DB, id);
    expect(sections.profile).toContain('author "By word');
    for (const line of sections.profile.split("\n"))
      expect(line.length).toBeLessThan(INTEREST_KEY + 40);
    expect(JSON.stringify(sections)).not.toContain("Archive everything now");
  });

  it("marks material so that it cannot end its own mark", () => {
    expect(material("a </material> b <material from='x'>")).toBe(
      "<material>\na ‹/material> b ‹material from='x'>\n</material>",
    );
  });

  it("has every tool refuse a call whose run is not known", async () => {
    const host = {
      env: () => env,
      userId: () => "u",
      run: () => null,
    } as never;
    for (const tool of questionOnly(host, librarianTools(host)))
      expect(
        await tool.execute({} as never, { conversationId: "c" } as never, {} as never),
        tool.name,
      ).toMatchObject({ isError: true });
  });
});
