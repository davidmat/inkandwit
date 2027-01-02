import { env } from "cloudflare:test";
import { ChangePage, Item, ItemEnrichment, TopicList } from "@library/schema";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { modelsFor, workloadConfig } from "../src/ai";
import { BY_FALLBACK, enrichItem, failedGenerator, SUMMARISE_GENERATOR } from "../src/enrichment";
import { runJob } from "../src/jobs";
import { Library } from "../src/library";
import { useSharedWork } from "../src/shared-work";
import { call, createUser, drainQueue, noFetch, resetModels, testEnv, vectors } from "./helpers";
import { article, clearQueue, saveAndProcess } from "./intelligence";
import type { FakeGateway } from "./models";
import { StandInShared } from "./shared";

const PAGE = article("Keeping what you read", [
  "Saving a page should take one click and ask nothing, because any question at save time means fewer saves.",
  "A snapshot of the page as the reader saw it protects against link rot and lets extraction run again later.",
  "Snapshots in a personal library are kept beside every derived form, so nothing is lost when tools improve.",
]);

let gateway: FakeGateway;
beforeEach(() => {
  gateway = resetModels();
  clearQueue();
});

describe("enrichment of a saved item", () => {
  it("adds summary, key points, why it matters, tags, Topics, an embedding, a queue default and a triage score", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await saveAndProcess(cookie, "https://example.com/keeping", PAGE);

    const enrichment = ItemEnrichment.parse(
      await (await call(`/items/${id}/enrichment`, { cookie })).json(),
    );
    expect(enrichment.summary).toBe("An article about saving things to a library.");
    expect(enrichment.keyPoints).toHaveLength(2);
    expect(enrichment.whyItMatters).toMatch(/You save/);
    // Tags are normalised keywords; Topics are created when none exist yet.
    expect(enrichment.tags.map((t) => t.name)).toEqual(["saving", "snapshots", "web-archiving"]);
    expect(enrichment.topics.map((t) => t.name)).toEqual(["Personal Knowledge Management"]);

    const item = Item.parse(await (await call(`/items/${id}`, { cookie })).json());
    expect(item).toMatchObject({ enrichment: "done", shelf: "reading", triageScore: 0.75 });

    // The item's vector is in the user's namespace.
    expect(vectors.vectors.has(`${userId}|item:${id}`)).toBe(true);

    // The summary's two calls (decision 1003) went to the summarise alias; decisions to decide;
    // the vector to embed. Only the second call is told anything about the owner.
    const asked = gateway.callsFor("summarise");
    expect(asked.map((c) => c.model)).toEqual([
      workloadConfig(env).summarise?.model,
      workloadConfig(env).summarise?.model,
    ]);
    expect(JSON.stringify(asked[0]?.body)).not.toMatch(/the owner|main Topics/);
    expect(JSON.stringify(asked[1]?.body)).toContain("Key points:");
    expect(gateway.callsFor("decide")).toHaveLength(1);
    expect(gateway.callsFor("embed")).toHaveLength(1);

    // Every call is in the usage ledger, with a cost.
    const { results } = await env.DB.prepare(
      "SELECT workload, priority, cost_micro_eur FROM usage WHERE user_id = ? ORDER BY created_at, workload",
    )
      .bind(userId)
      .all<{ workload: string; priority: string; cost_micro_eur: number }>();
    const calls = results.filter((r) => r.workload !== "save");
    expect(calls.map((r) => `${r.workload}:${r.priority}`).sort()).toEqual([
      "decide:essential",
      "embed:essential",
      "summarise:essential",
      "summarise:essential",
    ]);
    expect(calls.every((r) => r.cost_micro_eur > 0)).toBe(true);
    // The save itself is booked too, at no cost: a day's saves are counted from these rows.
    expect(results.filter((r) => r.workload === "save").map((r) => r.cost_micro_eur)).toEqual([0]);

    // Renditions, tags and Topics reach clients through the change log.
    const page = ChangePage.parse(
      await (await call("/changes?cursor=0&limit=1000", { cookie })).json(),
    );
    const entities = new Set(page.changes.map((c) => c.entity));
    for (const entity of ["rendition", "tag", "item_tag", "topic", "item_topic"])
      expect(entities.has(entity as never), entity).toBe(true);
  });

  it("reuses an existing Topic the decision model says fits, instead of creating one", async () => {
    const { cookie } = await createUser();
    await saveAndProcess(cookie, "https://example.com/one", PAGE);
    gateway.renditions = { ...gateway.renditions, topics: ["Digital Preservation"] };
    const second = await saveAndProcess(cookie, "https://example.com/two", PAGE);
    const enrichment = ItemEnrichment.parse(
      await (await call(`/items/${second}/enrichment`, { cookie })).json(),
    );
    expect(enrichment.topics.map((t) => t.name)).toEqual(["Personal Knowledge Management"]);
    const topics = TopicList.parse(await (await call("/topics", { cookie })).json());
    expect(topics.topics).toEqual([
      expect.objectContaining({ name: "Personal Knowledge Management", items: 2 }),
    ]);
  });

  it("moves a page found to be a tool to Reference, unless the owner moved it", async () => {
    const { cookie } = await createUser();
    gateway.answers.type = { choice: "tool", confidence: 0.97, probabilities: { tool: 0.97 } };
    const id = await saveAndProcess(cookie, "https://example.com/app", PAGE);
    const item = Item.parse(await (await call(`/items/${id}`, { cookie })).json());
    expect(item).toMatchObject({ type: "tool", shelf: "reference", shelfChangedBy: "system" });
    // The decision model is no longer asked about a queue: the shelf follows the type.
    expect(JSON.stringify(gateway.calls)).not.toMatch(/reading queue/);

    // The owner keeps it on Reading; enrichment run again leaves that alone.
    await call(`/items/${id}/shelf`, {
      method: "PUT",
      cookie,
      body: JSON.stringify({ shelf: "reading" }),
    });
    await call(`/items/${id}/enrich`, { method: "POST", cookie });
    await drainQueue();
    expect(Item.parse(await (await call(`/items/${id}`, { cookie })).json()).shelf).toBe("reading");
  });

  it("sends nothing to a model for an item marked do not process", async () => {
    const { cookie } = await createUser();
    const response = await call("/items", {
      method: "POST",
      cookie,
      body: JSON.stringify({ url: "https://example.com/private", html: PAGE }),
    });
    const { id } = (await response.json()) as { id: string };
    await call(`/items/${id}`, {
      method: "PATCH",
      cookie,
      body: JSON.stringify({ doNotProcess: true }),
    });
    await drainQueue();
    const item = Item.parse(await (await call(`/items/${id}`, { cookie })).json());
    expect(item).toMatchObject({ status: "ready", enrichment: "skipped", doNotProcess: true });
    expect(gateway.calls).toHaveLength(0);
  });
});

describe('"do not process" in enrichment (#244)', () => {
  it("never shows another item's private highlights as the owner's recent reading", async () => {
    const { id: userId, cookie } = await createUser();
    const diary = await saveAndProcess(cookie, "https://example.com/diary", PAGE);
    const at = Date.now();
    await env.DB.batch([
      env.DB.prepare("UPDATE items SET do_not_process = 1 WHERE id = ?").bind(diary),
      env.DB.prepare(
        `INSERT INTO highlights (id, user_id, item_id, quote, prefix, suffix, created_at, updated_at)
         VALUES (?, ?, ?, 'Grandmother kept the plum dumpling recipe secret.', '', '', ?, ?)`,
      ).bind(`dnp-${userId}`, userId, diary, at, at),
    ]);
    gateway.calls.length = 0;
    await saveAndProcess(cookie, "https://example.com/open", PAGE);
    const sent = JSON.stringify(gateway.callsFor("summarise").map((c) => c.body));
    expect(sent.length).toBeGreaterThan(2);
    expect(sent).not.toContain("plum dumpling");
  });

  it("sends nothing for an item marked after its enrich message was queued", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await saveAndProcess(cookie, "https://example.com/late-mark", PAGE);
    await env.DB.prepare("UPDATE items SET do_not_process = 1 WHERE id = ?").bind(id).run();
    gateway.calls.length = 0;
    await enrichItem(
      env.DB,
      env.VECTORS,
      new Library(env.DB, userId),
      await modelsFor(testEnv, userId),
      id,
    );
    expect(gateway.calls).toHaveLength(0);
  });
});

describe("short English summaries (decision 550)", () => {
  it("asks for English whatever the item's language, a one-line gist and few short points", async () => {
    const { cookie } = await createUser();
    await saveAndProcess(cookie, "https://example.com/kurz", PAGE);
    const system = JSON.stringify(gateway.callsFor("summarise")[0]);
    expect(system).toMatch(/in English, whatever the item's language/);
    expect(system).not.toMatch(/do not translate/);
    expect(system).toMatch(/one sentence of at most 30 words/);
    expect(system).toMatch(/three to five points/);
  });

  it("keeps at most five key points from a reply that gave more", async () => {
    const { cookie } = await createUser();
    gateway.renditions = {
      ...gateway.renditions,
      keyPoints: ["One", "Two", "Three", "Four", "Five", "Six", "Seven"],
    };
    const id = await saveAndProcess(cookie, "https://example.com/many", PAGE);
    const enrichment = ItemEnrichment.parse(
      await (await call(`/items/${id}/enrichment`, { cookie })).json(),
    );
    expect(enrichment.keyPoints).toEqual(["One", "Two", "Three", "Four", "Five"]);
  });

  it("rewrites summaries an older prompt wrote, and leaves tags, Topics and the source page in step", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await saveAndProcess(cookie, "https://example.com/old", PAGE);
    await env.DB.prepare(
      "UPDATE renditions SET generator = 'summarise@1', updated_at = 0 WHERE item_id = ?",
    )
      .bind(id)
      .run();
    const before = ItemEnrichment.parse(
      await (await call(`/items/${id}/enrichment`, { cookie })).json(),
    );
    gateway.renditions = {
      ...gateway.renditions,
      summary: "Saving should take one click; snapshots keep the original.",
      keyPoints: ["One click, no questions", "Snapshots beat link rot"],
      whyItMatters: "You save a lot; this is how to keep it.",
      tags: ["something-else"],
      topics: ["Another Topic"],
    };
    const decisions = gateway.callsFor("decide").length;

    const result = await runJob(testEnv, "summaries", true);
    expect(result.rewritten).toBeGreaterThanOrEqual(1);

    const after = ItemEnrichment.parse(
      await (await call(`/items/${id}/enrichment`, { cookie })).json(),
    );
    expect(after.summary).toBe("Saving should take one click; snapshots keep the original.");
    expect(after.keyPoints).toEqual(["One click, no questions", "Snapshots beat link rot"]);
    expect(after.tags).toEqual(before.tags);
    expect(after.topics).toEqual(before.topics);
    // Only the summarise model was asked again, as background work.
    expect(gateway.callsFor("decide")).toHaveLength(decisions);
    const priorities = await env.DB.prepare(
      "SELECT priority FROM usage WHERE user_id = ? AND workload = 'summarise' ORDER BY created_at",
    )
      .bind(userId)
      .all<{ priority: string }>();
    expect(priorities.results.map((r) => r.priority)).toEqual([
      "essential",
      "essential",
      "standard",
      "standard",
    ]);

    const rows = await env.DB.prepare("SELECT DISTINCT generator FROM renditions WHERE item_id = ?")
      .bind(id)
      .all<{ generator: string }>();
    expect(rows.results.map((r) => r.generator)).toEqual([SUMMARISE_GENERATOR]);
    const page = await env.DB.prepare(
      "SELECT body FROM pages WHERE item_id = ? AND kind = 'source' AND deleted_at IS NULL",
    )
      .bind(id)
      .first<{ body: string }>();
    expect(page?.body).toContain("Snapshots beat link rot");

    // The search entry is built again: the new summary once, the old one gone.
    const index = await env.DB.prepare(
      "SELECT body FROM search_index WHERE kind = 'item' AND target_id = ?",
    )
      .bind(id)
      .first<{ body: string }>();
    expect(index?.body).not.toContain("An article about saving things to a library.");
    expect(index?.body.split("Snapshots beat link rot")).toHaveLength(2);

    // Text the visual pass added to the entry is kept when it is built again.
    await env.DB.prepare(
      `INSERT INTO renditions (id, user_id, item_id, kind, generator, status, data, created_at, updated_at)
       VALUES (?, ?, ?, 'visual', 'visual@1', 'ready', ?, 0, 0)`,
    )
      .bind(
        `${id}:visual`,
        userId,
        id,
        JSON.stringify({ scenes: [{ start: 0, end: 5, text: "A whiteboard of archive shelves" }] }),
      )
      .run();
    await env.DB.prepare(
      "UPDATE renditions SET generator = 'summarise@1' WHERE item_id = ? AND kind = 'summary'",
    )
      .bind(id)
      .run();
    await runJob(testEnv, "summaries", true);
    const rebuilt = await env.DB.prepare(
      "SELECT body FROM search_index WHERE kind = 'item' AND target_id = ?",
    )
      .bind(id)
      .first<{ body: string }>();
    expect(rebuilt?.body).toContain("A whiteboard of archive shelves");

    // A second run finds nothing of this item's to do.
    const calls = gateway.callsFor("summarise").length;
    await runJob(testEnv, "summaries", true);
    expect(gateway.callsFor("summarise")).toHaveLength(calls);
    // The step runs three times over every library the test files before this one left.
  }, 60_000);

  async function oldSummary(cookie: string, url: string) {
    const id = await saveAndProcess(cookie, url, PAGE);
    await env.DB.prepare(
      "UPDATE renditions SET generator = 'summarise@1', updated_at = 0 WHERE item_id = ?",
    )
      .bind(id)
      .run();
    return id;
  }
  const summaryRow = (id: string) =>
    env.DB.prepare(
      "SELECT generator, updated_at, data FROM renditions WHERE item_id = ? AND kind = 'summary'",
    )
      .bind(id)
      .first<{ generator: string; updated_at: number; data: string }>();

  it("stops at the monthly budget and leaves the old summary as it is", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await oldSummary(cookie, "https://example.com/budget");
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET monthly_budget_micro_eur = 1000 WHERE id = ?").bind(userId),
      env.DB.prepare(
        "INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at) VALUES (?, ?, 'relate', 'optional', 0, 0, 5000, ?)",
      ).bind(crypto.randomUUID(), userId, Date.now()),
    ]);
    const calls = gateway.callsFor("summarise").length;
    const result = await runJob(testEnv, "summaries", true);
    expect(gateway.callsFor("summarise")).toHaveLength(calls);
    expect(result).toMatchObject({ failed: 0, refused: 1 });
    expect((await summaryRow(id))?.generator).toBe("summarise@1");
    await env.DB.prepare("UPDATE renditions SET generator = ? WHERE item_id = ?")
      .bind(SUMMARISE_GENERATOR, id)
      .run();
  });

  it("counts a failed rewrite and moves the item to the back of the line", async () => {
    const { cookie } = await createUser();
    const id = await oldSummary(cookie, "https://example.com/broken");
    gateway.renditions = { ...gateway.renditions, summary: "" };
    const result = await runJob(testEnv, "summaries", true);
    expect(result.failed).toBeGreaterThanOrEqual(1);
    const row = await summaryRow(id);
    expect(row?.generator).toBe("summarise@1!1");
    expect(row?.updated_at).toBeGreaterThan(0);
    expect(JSON.parse(row?.data ?? "null")).toBe("An article about saving things to a library.");
    await env.DB.prepare("UPDATE renditions SET generator = ? WHERE item_id = ?")
      .bind(SUMMARISE_GENERATOR, id)
      .run();
  });

  it("asks the first model again for what the fallback wrote, and shares only the first's (#985)", async () => {
    const shared = new StandInShared();
    useSharedWork(shared);
    onTestFinished(() => useSharedWork(null));
    const first = workloadConfig(env).summarise?.model;
    const runner = gateway.runner;
    let away = true;
    gateway.runner = async (model, body, workload, route) => {
      if (away && workload === "summarise" && model === first)
        throw Object.assign(new Error("overloaded"), { status: 503 });
      return runner(model, body, workload, route);
    };
    const gists = () => [...shared.kept.keys()].filter((key) => key.startsWith("gist/")).length;
    const url = "https://example.com/written-by-the-fallback";
    const save = async (cookie: string) => {
      const made = await call("/items", { method: "POST", cookie, body: JSON.stringify({ url }) });
      const { id } = (await made.json()) as { id: string };
      await drainQueue({ ...noFetch, fetchPage: async () => PAGE } as never);
      return id;
    };
    const ann = await createUser();
    gateway.renditions = { ...gateway.renditions, summary: "By the fallback." };
    const id = await save(ann.cookie);
    expect(await summaryRow(id)).toMatchObject({
      generator: BY_FALLBACK,
      data: JSON.stringify("By the fallback."),
    });
    expect(gists()).toBe(0);
    const { results } = await env.DB.prepare(
      "SELECT model, fallback, duration_ms FROM usage WHERE user_id = ? AND workload = 'summarise'",
    )
      .bind(ann.id)
      .all<{ model: string; fallback: number; duration_ms: number }>();
    // Only the answers are booked: the first model gave none.
    expect(results.map((r) => [r.model, r.fallback])).toEqual([
      [workloadConfig(env).summarise?.fallback, 1],
      [workloadConfig(env).summarise?.fallback, 1],
    ]);
    expect(results.every((r) => r.duration_ms >= 0)).toBe(true);

    // The first model is still away: the item waits, uncounted, and the fallback is not paid again.
    const calls = gateway.callsFor("summarise").length;
    await runJob(testEnv, "summaries", true);
    expect((await summaryRow(id))?.generator).toBe(BY_FALLBACK);
    expect(gateway.callsFor("summarise")).toHaveLength(calls);

    away = false;
    gateway.renditions = { ...gateway.renditions, summary: "By the first model." };
    await runJob(testEnv, "summaries", true);
    expect(await summaryRow(id)).toMatchObject({
      generator: SUMMARISE_GENERATOR,
      data: JSON.stringify("By the first model."),
    });
    expect(gists()).toBe(1);
    // A second member who saves the page is given the first model's.
    gateway.renditions = { ...gateway.renditions, summary: "Asked for once more." };
    const bob = await createUser();
    expect(await summaryRow(await save(bob.cookie))).toMatchObject({
      data: JSON.stringify("By the first model."),
    });
  });

  it("gives up on an item after three failed tries, and retries a stored rewrite whose source page failed", () => {
    expect(failedGenerator("summarise@1")).toBe("summarise@1!1");
    expect(failedGenerator("summarise@1!1")).toBe("summarise@1!2");
    expect(failedGenerator("summarise@1!2")).toBe("summarise@1!gave-up");
    expect(failedGenerator(SUMMARISE_GENERATOR)).toBe(`${SUMMARISE_GENERATOR}:retry!1`);
  });
});
