import { env } from "cloudflare:test";
import { Me, SearchResponse } from "@library/schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as changes from "../src/admin";
import { actorOf } from "../src/admin-audit";
import { effectiveConfig, forgetSettings, workloadConfig } from "../src/ai";
import { forgetSessions } from "../src/auth";
import { EncyclopediaActions } from "../src/encyclopedia/actions";
import { STALLED_AFTER_MS } from "../src/pipeline";
import { recoverStalledReembeds } from "../src/reembed";
import { call, createUser, drainQueue, queued, resetModels, testEnv, vectors } from "./helpers";
import { article, clearQueue, highlightPassage, saveAndProcess } from "./intelligence";
import type { FakeGateway } from "./models";
import { moveToStore } from "./store-copy";

/**
 * The admin's AI settings (decision 179), asked for as the portal's service asks for them, the one
 * door (decision 871): who may is that service's test. Settings apply to every account, so each
 * test puts the defaults back afterwards.
 */
let gateway: FakeGateway;
beforeEach(() => {
  gateway = resetModels();
  clearQueue();
});
afterEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM ai_settings"),
    env.DB.prepare("DELETE FROM reembeds"),
  ]);
  forgetSettings();
  clearQueue();
});

async function createAdmin() {
  const user = await createUser("Owner");
  await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(user.id).run();
  return user;
}

/**
 * Keeps the re-embedding runs of these accounts only, and drops the others' runs and messages.
 * A change of embedding model starts a run for every account, and the test files share one
 * database: by the time this file runs, hundreds of accounts of other tests are in it, and four
 * messages for each of them took a test of this file to the time limit on a slow runner.
 */
async function keepRunsOf(...accounts: string[]) {
  queued.splice(
    0,
    queued.length,
    ...queued.filter((m) => m.stage !== "reembed" || accounts.includes(m.userId)),
  );
  await env.DB.prepare(
    `DELETE FROM reembeds WHERE user_id NOT IN (${accounts.map(() => "?").join(", ")})`,
  )
    .bind(...accounts)
    .run();
}

const actor = (adminId: string) => actorOf(env.DB, adminId, "portal");
const settings = () => changes.aiSettings(testEnv);

/** Sets a workload's model: the settings after it, or the refusal. */
async function put(adminId: string, workload: string, body: unknown) {
  const done = await changes.setModel(testEnv, await actor(adminId), workload, body);
  return changes.isProblem(done) ? done : { status: 200 as const, view: await settings() };
}

/** Puts a workload back on its default: the settings after it, or the refusal. */
async function reset(adminId: string, workload: string) {
  const done = await changes.resetModel(testEnv, await actor(adminId), workload);
  return changes.isProblem(done) ? done : { status: 200 as const, view: await settings() };
}

/** The settings after a change that was not refused. */
function viewOf(answer: Awaited<ReturnType<typeof put>>) {
  if (!("view" in answer)) throw new Error(`refused: ${answer.error}`);
  return answer.view;
}

const CHAT_PRICE = { input: 2, output: 10 };

describe("the admin's AI settings", () => {
  it("gives a stored setting of the default's model the default's levels (decision 1981)", async () => {
    const { id } = await createAdmin();
    const standard = workloadConfig(testEnv).agent;
    const store = async (setting: object) => {
      await env.DB.prepare(
        "INSERT OR REPLACE INTO ai_settings (workload, setting, updated_by, updated_at) VALUES ('agent', ?, ?, 1)",
      )
        .bind(JSON.stringify({ kind: "chat", price: CHAT_PRICE, ...setting }), id)
        .run();
      return (await effectiveConfig(testEnv, { fresh: true })).agent;
    };
    expect(standard?.chatEffort).toBeDefined();
    expect(await store({ model: standard?.model })).toMatchObject({
      effort: standard?.effort,
      chatEffort: standard?.chatEffort,
    });
    // A level that was chosen stands, and another model keeps its own.
    expect(await store({ model: standard?.model, effort: "max" })).not.toHaveProperty("chatEffort");
    expect(await store({ model: "anthropic/another" })).not.toHaveProperty("effort");
  });

  it("/me says who is an admin", async () => {
    const member = await createUser();
    expect(Me.parse(await (await call("/me", { cookie: member.cookie })).json()).admin).toBe(false);
    const owner = await createAdmin();
    expect(Me.parse(await (await call("/me", { cookie: owner.cookie })).json()).admin).toBe(true);
  });

  it("lists every workload with its default model, and the catalogue of models to pick from", async () => {
    const view = await settings();
    const base = workloadConfig(env);
    expect(view.workloads.map((w) => w.workload).sort()).toEqual(
      [
        "agent",
        "decide",
        "describe",
        "embed",
        "recipe",
        "relate",
        "repair",
        "summarise",
        "transcribe",
        "watch",
        "websearch",
      ].sort(),
    );
    const decide = view.workloads.find((w) => w.workload === "decide");
    expect(decide).toMatchObject({
      kind: "decision",
      current: { model: base.decide.model },
      changed: null,
    });
    expect(decide?.current).toEqual(decide?.default);
    for (const kind of ["chat", "decision", "embedding", "video", "speech", "search"])
      expect(
        view.catalogue.some((m) => m.kind === kind),
        kind,
      ).toBe(true);
    expect(view.embedDimensions).toBe(1024);
    expect(view.reembed).toBeNull();
    // Web search is set here too: the provider and how many results a search returns.
    expect(view.workloads.find((w) => w.workload === "websearch")?.current).toEqual({
      kind: "search",
      model: base.websearch.model,
      limit: base.websearch.limit,
      price: base.prices.websearch,
    });
  });

  it("offers every default model in the catalogue, at the price the default meters", async () => {
    const view = await settings();
    for (const state of view.workloads) {
      const entry = view.catalogue.find(
        (m) => m.model === state.default.model && m.kind === state.kind,
      );
      expect(entry, state.workload).toBeDefined();
      expect(state.default.price, state.workload).toEqual(entry?.price);
      const fallback = state.default.kind === "chat" ? state.default.fallback : undefined;
      if (fallback) expect(view.catalogue.some((m) => m.model === fallback)).toBe(true);
    }
    // Model names use the gateway's dotted versions; the dashed ones answer 404 (decision 400).
    for (const m of view.catalogue) expect(m.model, m.model).not.toMatch(/claude-\w+-\d+-\d/);
  });

  it("tries one real web search with the provider in use", async () => {
    const { id } = await createAdmin();
    const ask = async (query: string) => changes.tryWebSearch(testEnv, await actor(id), query);
    expect(await ask("q")).toMatchObject({ status: 400 });

    const trial = await ask("message queue backpressure");
    if (changes.isProblem(trial)) throw new Error(trial.error);
    expect(trial).toMatchObject({ provider: "ceramic", ok: true, error: null });
    expect(trial.results.map((r) => r.url)).toEqual([
      "https://queues.example/backpressure-in-practice",
      "https://blog.example/delivery",
      "https://news.example/top-10-queue-tools",
    ]);
    const used = await env.DB.prepare(
      "SELECT priority FROM usage WHERE user_id = ? AND workload = 'websearch'",
    )
      .bind(id)
      .all<{ priority: string }>();
    expect(used.results).toEqual([{ priority: "standard" }]);

    // A key the gateway refuses is shown, not thrown.
    gateway.webSearchStatus = 400;
    const failed = await ask("queues");
    expect(failed).toMatchObject({ ok: false, results: [] });
    expect((failed as { error: string }).error).toMatch(/web search failed \(400\)/);
    gateway.webSearchStatus = 200;
  });

  it("switches the web search provider, and refuses a setting of another kind", async () => {
    const { id } = await createAdmin();
    const linkup = { kind: "search", model: "linkup", limit: 5, price: { input: 5000, output: 0 } };
    const view = viewOf(await put(id, "websearch", linkup));
    expect(view.workloads.find((w) => w.workload === "websearch")?.current).toEqual(linkup);
    expect(
      (await put(id, "websearch", { kind: "chat", model: "x", price: CHAT_PRICE })).status,
    ).toBe(400);
    expect((await put(id, "websearch", { ...linkup, limit: 11 })).status).toBe(400);
    expect((await reset(id, "websearch")).status).toBe(200);
  });

  it("switches a feature's model for every account, meters at its price, and resets to the default", async () => {
    const { id } = await createAdmin();
    const member = await createUser();
    const view = viewOf(
      await put(id, "summarise", {
        kind: "chat",
        model: "provider/new-model",
        fallback: "provider/backup",
        price: CHAT_PRICE,
      }),
    );
    const summarise = view.workloads.find((w) => w.workload === "summarise");
    expect(summarise?.current).toMatchObject({
      model: "provider/new-model",
      fallback: "provider/backup",
    });
    expect(summarise?.changed).toMatchObject({ by: expect.any(String) });

    // Both were tried with one small call each before they were saved, booked to no member.
    const tried = gateway.callsFor("summarise");
    expect(tried.map((c) => c.model)).toEqual(["provider/new-model", "provider/backup"]);
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM usage WHERE user_id = ?").bind(id).first(),
    ).toEqual({ n: 0 });
    gateway.calls = [];

    // Another account's next save is summarised by the new model.
    await saveAndProcess(
      member.cookie,
      "https://example.com/switch",
      article("Switching models", [
        "Saving a page should take one click and ask nothing, because any question at save time means fewer saves.",
        "A snapshot of the page as the reader saw it protects against link rot and lets extraction run again later.",
      ]),
    );
    expect(gateway.summaries().map((c) => c.model)).toEqual(["provider/new-model"]);
    const cost = await env.DB.prepare(
      "SELECT cost_micro_eur FROM usage WHERE user_id = ? AND workload = 'summarise'",
    )
      .bind(member.id)
      .first<{ cost_micro_eur: number }>();
    expect(cost?.cost_micro_eur).toBeGreaterThan(0);

    const after = viewOf(await reset(id, "summarise")).workloads.find(
      (w) => w.workload === "summarise",
    );
    expect(after?.current).toEqual(after?.default);
    expect(after?.changed).toBeNull();
  });

  it("saves no model that cannot be called, and says why in its own words (#989)", async () => {
    const { id } = await createAdmin();
    const changesMade = async () =>
      (
        await env.DB.prepare(
          "SELECT (SELECT COUNT(*) FROM ai_settings_changes) + (SELECT COUNT(*) FROM admin_audit) AS n",
        ).first<{ n: number }>()
      )?.n;
    const before = await changesMade();
    const typed = (model: string) => ({ kind: "chat", model, price: CHAT_PRICE });

    // The harness does not know the name: no model is called to find out.
    expect(await put(id, "agent", typed("anthropic/claude-sonnet-99"))).toMatchObject({
      status: 400,
      error: expect.stringContaining("Librarian cannot run this model"),
    });
    expect(gateway.calls).toEqual([]);

    const runner = gateway.runner;
    const refuse = (status: number) => {
      gateway.runner = async (model, body, workload, route) => {
        if (model === "provider/no-such")
          return Response.json({ errors: [{ message: "key sk-12345 is bad" }] }, { status });
        return runner(model, body, workload, route);
      };
    };
    for (const [status, words] of [
      [404, "does not know this model"],
      [401, "may not use this model"],
      [503, "did not answer"],
    ] as const) {
      refuse(status);
      const refused = await put(id, "summarise", typed("provider/no-such"));
      expect(refused).toMatchObject({ status: 400, error: expect.stringContaining(words) });
      expect(JSON.stringify(refused)).not.toContain("sk-12345");
    }
    // A fallback that cannot be called is refused as well.
    const model = workloadConfig(env).summarise?.model ?? "";
    expect(
      await put(id, "summarise", { ...typed(model), fallback: "provider/no-such" }),
    ).toMatchObject({ status: 400 });

    expect(await changesMade()).toBe(before);
    for (const state of (await settings()).workloads) expect(state.changed).toBeNull();
  });

  it("tries every kind of workload the way it is called, and books the trials to no member", async () => {
    const { id } = await createAdmin();
    const figure = async (name: string) =>
      (
        await env.DB.prepare("SELECT COALESCE(SUM(value), 0) AS n FROM stat_days WHERE metric = ?")
          .bind(name)
          .first<{ n: number }>()
      )?.n ?? 0;
    const calls = await figure("upkeep.trials.calls");
    const spent = await figure("upkeep.trials.spend");
    for (const state of (await settings()).workloads) {
      if (state.workload === "embed") continue;
      expect((await put(id, state.workload, state.default)).status, state.workload).toBe(200);
      expect(gateway.callsFor(state.workload).length, state.workload).toBeGreaterThan(0);
    }
    expect(await figure("upkeep.trials.calls")).toBe(calls + gateway.calls.length);
    expect(await figure("upkeep.trials.spend")).toBeGreaterThan(spent);
  });

  it("refuses a setting of the wrong kind, an embedding of the wrong size, and a fallback for the Librarian", async () => {
    const { id } = await createAdmin();
    expect((await put(id, "decide", { kind: "chat", model: "x", price: CHAT_PRICE })).status).toBe(
      400,
    );
    const wrongSize = await put(id, "embed", {
      kind: "embedding",
      model: "other-embedding",
      protocol: "workers-ai",
      dimensions: 768,
      minSimilarity: 0.5,
      price: { input: 0.01, output: 0 },
    });
    expect(wrongSize).toMatchObject({ status: 400, error: expect.stringMatching(/1024/) });
    expect(
      (
        await put(id, "agent", {
          kind: "chat",
          model: "a",
          fallback: "b",
          price: CHAT_PRICE,
        })
      ).status,
    ).toBe(400);
    expect((await reset(id, "nothing")).status).toBe(404);
  });

  it("re-embeds every library when the embedding model changes, searching by keyword meanwhile", async () => {
    const { id: admin } = await createAdmin();
    const member = await createUser();
    const item = await saveAndProcess(
      member.cookie,
      "https://example.com/embeddings",
      article("Vectors and meaning", [
        "Embeddings place texts with similar meaning near each other, so a search can find a passage without sharing a word.",
        "Vectors from two different models live in different spaces, so they cannot be compared with each other at all.",
        "A library that changes its embedding model has to embed every text again before meaning-based search works.",
      ]),
    );
    await highlightPassage(member.cookie, item, "Embeddings place texts", "Worth remembering");
    await drainQueue();
    gateway.calls = [];

    const started = viewOf(
      await put(admin, "embed", {
        kind: "embedding",
        model: "new-embedding",
        protocol: "workers-ai",
        dimensions: 1024,
        minSimilarity: 0.4,
        price: { input: 0.02, output: 0 },
      }),
    ).reembed;
    expect(started).toMatchObject({ model: "new-embedding", running: true, done: 0 });
    expect(started?.total).toBeGreaterThanOrEqual(3); // the item, the highlight and its note
    // Every account has a run of its own, one with nothing to embed too.
    for (const account of [member.id, admin])
      expect(queued.some((m) => m.stage === "reembed" && m.userId === account)).toBe(true);
    await keepRunsOf(member.id, admin);

    // Until the run ends, search does not compare old vectors with new ones.
    const during = SearchResponse.parse(
      await (await call("/search?q=meaning", { cookie: member.cookie })).json(),
    );
    expect(during.meaning).toBe(false);

    await drainQueue();
    const embedded = gateway.callsFor("embed");
    expect(embedded.length).toBeGreaterThan(0);
    expect(embedded.every((c) => c.model === "new-embedding")).toBe(true);
    const finished = (await settings()).reembed;
    expect(finished).toMatchObject({ running: false });
    expect(finished?.done).toBe(finished?.total);

    const afterRun = SearchResponse.parse(
      await (await call("/search?q=meaning", { cookie: member.cookie })).json(),
    );
    expect(afterRun.meaning).toBe(true);
    expect(gateway.callsFor("embed").at(-1)?.model).toBe("new-embedding");
  });

  it("starts a re-embedding again when its messages were lost, and embeds a capture's description (#261)", async () => {
    const { id } = await createAdmin();
    const member = await createUser("Member");
    const item = await saveAndProcess(
      member.cookie,
      "https://example.com/lost-reembed",
      article("Drawings and meaning", [
        "A drawing can carry an idea that the words beside it only point at, and a library should keep both.",
        "Captures of pictures are searched by what they show, which a model describes in a sentence or two.",
        "Without that description, a picture is invisible to any search that works by meaning rather than words.",
      ]),
    );
    const { highlight } = await highlightPassage(member.cookie, item, "A drawing can carry");
    const highlightId = highlight.id;
    // As a capture of a picture: no text of its own, only what it shows.
    await env.DB.prepare("UPDATE highlights SET quote = '', description = ? WHERE id = ?")
      .bind("A hand-drawn heron standing in shallow water", highlightId)
      .run();
    await drainQueue();
    // A page embedded before pages had their own kind, with a vector under the old one.
    const page = await new EncyclopediaActions(env.DB, member.id).createPage({
      kind: "concept",
      title: "Drawings",
      summary: "What a drawing carries.",
      body: `A drawing can carry an idea [item:${item}].`,
      reason: "test",
    });
    if ("error" in page) throw new Error(page.error);
    const legacy = `${member.id}|concept_page:${page.pageId}`;
    vectors.vectors.set(legacy, {
      id: `concept_page:${page.pageId}`,
      values: [1, 0, 0],
      namespace: member.id,
    });

    const response = await put(id, "embed", {
      kind: "embedding",
      model: "new-embedding",
      protocol: "workers-ai",
      dimensions: 1024,
      minSimilarity: 0.4,
      price: { input: 0.02, output: 0 },
    });
    expect(response.status).toBe(200);
    // Every message of the run is dropped, as after its retries ran out.
    await keepRunsOf(member.id);
    clearQueue();
    const at = Date.now();
    expect(await recoverStalledReembeds(testEnv, STALLED_AFTER_MS, at)).toBe(0);
    const later = at + STALLED_AFTER_MS + 1;
    // A sweep whose message cannot be sent gives its claim back: the next sweep retries at once.
    const down = {
      ...testEnv,
      INGEST: {
        send: async () => {
          throw new Error("queue down");
        },
      } as unknown as Queue,
    };
    expect(await recoverStalledReembeds(down, STALLED_AFTER_MS, later)).toBe(0);
    const requeued = await recoverStalledReembeds(testEnv, STALLED_AFTER_MS, later);
    expect(requeued).toBe(1);
    expect(queued.some((m) => m.stage === "reembed" && m.userId === member.id)).toBe(true);
    // A second sweep at the same time sends nothing more.
    expect(await recoverStalledReembeds(testEnv, STALLED_AFTER_MS, later)).toBe(0);

    gateway.calls = [];
    await drainQueue();
    const texts = gateway
      .callsFor("embed")
      .flatMap((c) => (c.body.text ?? c.body.input) as string[]);
    expect(texts).toContainEqual(expect.stringContaining("A hand-drawn heron"));
    // The page has its new vector, and the old-kind one is gone.
    expect(vectors.vectors.has(`${member.id}|page:${page.pageId}`)).toBe(true);
    expect(vectors.vectors.has(legacy)).toBe(false);
    const run = await env.DB.prepare("SELECT finished_at FROM reembeds WHERE user_id = ?")
      .bind(member.id)
      .first<{ finished_at: number | null }>();
    expect(run?.finished_at).not.toBeNull();
  });

  it("makes the vectors again of a library put back from a backup", async () => {
    const { id, cookie } = await createUser("Restored");
    const item = await saveAndProcess(
      cookie,
      "https://example.com/restored-vectors",
      article("Restored", [
        "A library put back from a backup has its text again, and its vectors are made from that text.",
        "Until they are, its search finds things by their words only, as while the model changes.",
        "Nothing about the vectors is kept in a backup, because everything in them can be made again.",
      ]),
    );
    vectors.vectors.clear();
    // What the keeper writes after a restore (apps/keeper/src/restore.ts, `askForVectors`).
    await env.DB.prepare(
      "INSERT INTO reembeds (user_id, model, kind, started_at, updated_at) VALUES (?, '', 'item', ?, 0)",
    )
      .bind(id, Date.now())
      .run();
    expect(await recoverStalledReembeds(testEnv, STALLED_AFTER_MS)).toBe(1);
    await drainQueue();
    expect(vectors.vectors.has(`${id}|item:${item}`)).toBe(true);
    const run = await env.DB.prepare(
      "SELECT model, total, finished_at FROM reembeds WHERE user_id = ?",
    )
      .bind(id)
      .first<{ model: string; total: number; finished_at: number | null }>();
    expect(run).toMatchObject({ model: workloadConfig(env).embed.model, total: 2 });
    expect(run?.finished_at).not.toBeNull();
  });

  it("counts and embeds a library where it lives, in its member's own store too", async () => {
    const { id, cookie } = await createUser("Moved, restored");
    const item = await saveAndProcess(
      cookie,
      "https://example.com/moved-vectors",
      article("Moved", [
        "A library in a store of its own is embedded again from the text its store holds.",
        "The run and how far it got are kept with the account, where every account's run is.",
        "What there is to embed is counted in the store, since the database holds none of it.",
      ]),
    );
    await moveToStore(id);
    forgetSessions();
    // Made after the move: only the store holds it, so a count from the database misses it.
    await highlightPassage(cookie, item, "A library in a store", "Counted where it is");
    await drainQueue();
    vectors.vectors.clear();
    await env.DB.prepare(
      "INSERT INTO reembeds (user_id, model, kind, started_at, updated_at) VALUES (?, '', 'item', ?, 0)",
    )
      .bind(id, Date.now())
      .run();
    expect(await recoverStalledReembeds(testEnv, STALLED_AFTER_MS)).toBe(1);
    await drainQueue();
    const run = await env.DB.prepare(
      "SELECT total, done, finished_at FROM reembeds WHERE user_id = ?",
    )
      .bind(id)
      .first<{ total: number; done: number; finished_at: number | null }>();
    // The item, the highlight and its note.
    expect(run).toMatchObject({ total: 4, done: 4 });
    expect(run?.finished_at).not.toBeNull();
    expect(vectors.vectors.has(`${id}|item:${item}`)).toBe(true);
    expect([...vectors.vectors.keys()].filter((key) => key.startsWith(`${id}|`))).toHaveLength(3);
  });

  it("does not re-embed when only the embedding price or cutoff changes", async () => {
    const { id } = await createAdmin();
    const base = workloadConfig(env).embed;
    const view = viewOf(
      await put(id, "embed", {
        kind: "embedding",
        ...base,
        minSimilarity: 0.6,
        price: { input: 0.5, output: 0 },
      }),
    );
    expect(view.reembed).toBeNull();
    expect(queued.some((m) => m.stage === "reembed")).toBe(false);
  });
});
