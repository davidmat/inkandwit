/**
 * Milestone 12: the Librarian's Encyclopedia runs, from recorded model turns (test/agent.ts). The
 * compile run takes in new material, upkeep checks pages and fills gaps from the web as
 * Acquisitions, and comments are answered, with item moves only on the owner's explicit words.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import {
  AcquisitionList,
  Activity,
  CardList,
  Item,
  ItemEnrichment,
  Page,
  PageComment,
  PageList,
  SearchResponse,
} from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { Activities } from "../src/activity";
import { AGENT_MAX_TOKENS } from "../src/agent/output-limit";
import { agentRuntime } from "../src/agent/runtime";
import { EncyclopediaActions } from "../src/encyclopedia/actions";
import { Comments } from "../src/encyclopedia/comments";
import { MAX_GIVE_BACKS } from "../src/encyclopedia/pending";
import { faux, type RecordedTurn, replay } from "./agent";
import { call, createUser, resetModels, testEnv } from "./helpers";
import { article, highlightPassage, saveAndProcess } from "./intelligence";

const runtime = agentRuntime(testEnv);
const librarian = (userId: string) => env.LIBRARIAN.get(env.LIBRARIAN.idFromName(userId));

beforeEach(() => {
  resetModels();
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

function recorded(turns: RecordedTurn[]): string[] {
  const requests: string[] = [];
  faux.setResponses(replay(turns, requests));
  return requests;
}

async function settleAll(userId: string) {
  const stub = librarian(userId);
  for (const run of await stub.runs()) await stub.settle(run.id);
}

const ARCHIVING = article("Link rot and archiving", [
  "Half of all links cited in court opinions stop working within a decade.",
  "Archiving a snapshot of every saved page keeps the original text available.",
]);
const QUEUES = article("Backpressure in message queues", [
  "A queue that accepts work faster than it drains will eventually run out of memory.",
  "Backpressure tells the producer to slow down before that happens.",
]);

async function concept(userId: string, title: string, body: string) {
  const result = await new EncyclopediaActions(env.DB, userId).createPage({
    kind: "concept",
    title,
    summary: `An overview of ${title.toLowerCase()}.`,
    body,
    reason: "test",
  });
  if ("error" in result) throw new Error(result.error);
  return result.pageId;
}

async function takeAll(userId: string) {
  await env.DB.prepare("UPDATE encyclopedia_pending SET taken_at = 1 WHERE user_id = ?")
    .bind(userId)
    .run();
}

async function spend(userId: string, share: number) {
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET monthly_budget_micro_eur = 10000000 WHERE id = ?").bind(
      userId,
    ),
    env.DB.prepare(
      "INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at) VALUES (?, ?, 'relate', 'optional', 0, 0, ?, ?)",
    ).bind(crypto.randomUUID(), userId, Math.round(10_000_000 * share), Date.now()),
  ]);
}

describe("the compile run", () => {
  it("takes in only the new material and the pages it touches, and refuses an uncited page", async () => {
    const { id, cookie } = await createUser();
    const queues = await saveAndProcess(cookie, "https://example.com/queues", QUEUES);
    await concept(
      id,
      "Backpressure",
      `Backpressure tells the producer to slow down [item:${queues}].`,
    );
    await takeAll(id);

    const itemId = await saveAndProcess(cookie, "https://example.com/rot", ARCHIVING);
    await highlightPassage(
      cookie,
      itemId,
      "Half of all links cited in court opinions stop working",
    );

    const requests = recorded([
      {
        tools: [
          {
            name: "create_page",
            arguments: {
              kind: "concept",
              title: "Link rot",
              summary: "Links that stop working.",
              body: "Links stop working within a decade [item:@item(Link rot)]. Everyone knows this.",
              reason: "Two sources on it",
            },
          },
        ],
      },
      {
        tools: [
          {
            name: "create_page",
            arguments: {
              kind: "concept",
              title: "Link rot",
              summary: "Links that stop working.",
              body: "By one count, “half of all links cited in court opinions stop working” [highlight:@highlight(court opinions)]. Archiving a snapshot keeps the original text [item:@item(Link rot)].",
              reason: "The owner's highlight and the article",
              parents: [
                {
                  pageId: "@page(Personal Knowledge Management)",
                  relation: "part_of",
                  explanation: "Filed under the item's Topic",
                },
              ],
            },
          },
        ],
      },
      { text: "Wrote one page." },
    ]);
    const receipt = await runtime.run(id, { kind: "compile" }, "compile:test-1");
    expect(receipt.status).toBe("submitted");
    await settleAll(id);

    // The prompt names the new item and its highlight, strongest first, and not the untouched page.
    expect(requests[0]).toMatch(/\[highlight:[^\]]+\] NEW; the owner's highlight, weight 1/);
    expect(requests[0]).toContain("Link rot and archiving");
    expect(requests[0]).not.toContain("Backpressure");
    // The prompt carries the house style (decision 560).
    expect(requests[0]).toContain("House style for every page");
    expect(requests[0]).not.toContain("Say so when a page rests only on unread sources");
    // The uncited sentence was refused, with the reason.
    expect(requests[1]).toContain("cite nothing");

    const { pages } = await json("/pages?kind=concept", cookie, PageList);
    const rot = pages.find((p) => p.title === "Link rot");
    expect(rot).toBeDefined();
    const page = await json(`/pages/${rot?.id}`, cookie, Page);
    expect(page.citations.map((c) => c.type).sort()).toEqual(["highlight", "item"]);
    expect(page.links).toEqual([
      expect.objectContaining({
        relation: expect.objectContaining({ key: "part_of" }),
        direction: "out",
      }),
    ]);
    expect(page.revisions[0]).toMatchObject({ cause: "compile" });
    // Each revision says why it was made, as its line of the activity log does.
    const made = (await new Activities(env.DB, id).get(page.revisions[0]?.activityId ?? ""))
      ?.reason;
    expect(made).toBeTruthy();
    expect(page.revisions[0]?.reason).toBe(made);
    const left = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM encyclopedia_pending WHERE user_id = ? AND taken_at IS NULL",
    )
      .bind(id)
      .first<{ n: number }>();
    expect(left?.n).toBe(0);
    // Every page the run wrote is in the activity log with its reason.
    const { activities } = (await (await call("/activity", { cookie })).json()) as {
      activities: unknown[];
    };
    expect(
      Activity.array()
        .parse(activities)
        .find((a) => a.action === "create_page")?.reason,
    ).toBe("The owner's highlight and the article");
  });

  it("at the allowance still summarises a save and finds it, while page writing waits", async () => {
    const { id, cookie } = await createUser();
    await spend(id, 1);
    const itemId = await saveAndProcess(cookie, "https://example.com/capped", ARCHIVING);
    const enrichment = await json(`/items/${itemId}/enrichment`, cookie, ItemEnrichment);
    expect(enrichment.summary).not.toBeNull();
    const found = await json("/search?q=archiving", cookie, SearchResponse);
    expect(found.results.map((r) => r.id)).toContain(itemId);
    const receipt = await runtime.run(id, { kind: "compile" }, "compile:capped");
    expect(receipt).toMatchObject({ status: "skipped", reason: "fair use: page writing waits" });
    const waiting = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM encyclopedia_pending WHERE user_id = ? AND taken_at IS NULL",
    )
      .bind(id)
      .first<{ n: number }>();
    expect(waiting?.n).toBe(1);
  });

  // Issue #142: Workers AI cut every reply at 256 tokens when no limit was sent, and the run still
  // marked its material as taken in.
  const open = async (userId: string) =>
    (
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM encyclopedia_pending WHERE user_id = ? AND taken_at IS NULL",
      )
        .bind(userId)
        .first<{ n: number }>()
    )?.n;

  it("sends an output limit with every model call, and keeps the material of a run that ends", async () => {
    const { id, cookie } = await createUser();
    await saveAndProcess(cookie, "https://example.com/limit", ARCHIVING);
    const limits: unknown[] = [];
    faux.setResponses([
      (_context, options) => {
        limits.push(options?.maxTokens);
        return fauxAssistantMessage("Nothing to write yet.");
      },
    ]);
    expect(await runtime.run(id, { kind: "compile" }, "compile:limit")).toMatchObject({
      status: "submitted",
    });
    await settleAll(id);
    expect(limits).toEqual([AGENT_MAX_TOKENS]);
    expect(await open(id)).toBe(0);
  });

  it("gives back the material of a run whose reply was cut off at the limit", async () => {
    const { id, cookie } = await createUser();
    await saveAndProcess(cookie, "https://example.com/cut-off", ARCHIVING);
    faux.setResponses([
      fauxAssistantMessage("I will write the page on link r", { stopReason: "length" }),
    ]);
    await runtime.run(id, { kind: "compile" }, "compile:cut-off");
    await settleAll(id);
    expect(await open(id)).toBe(1);
  });

  it("gives back the material of a run that fails after an eviction, with no other run", async () => {
    const { id, cookie } = await createUser();
    await saveAndProcess(cookie, "https://example.com/fails-later", ARCHIVING);
    let release = () => {};
    const stuck = new Promise<void>((resolve) => {
      release = resolve;
    });
    faux.setResponses([
      async () => {
        await stuck;
        throw new Error("the object was evicted");
      },
      fauxAssistantMessage("I will write the page on link r", { stopReason: "length" }),
    ]);
    await runtime.run(id, { kind: "compile" }, "compile:fails-later");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await open(id)).toBe(0);
    await runInDurableObject(librarian(id), (_instance, state) => {
      try {
        state.abort("evicted");
      } catch {}
    }).catch(() => {});
    release();
    // Nobody waits for the run or starts another: only the object's own alarm wakes it.
    for (let i = 0; i < 60 && (await open(id)) === 0; i++) {
      await runDurableObjectAlarm(librarian(id)).catch(() => false);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(await open(id)).toBe(1);
  });

  it("gives back marks a compile took before it was cut short, with no run to cover them", async () => {
    const { id, cookie } = await createUser();
    await saveAndProcess(cookie, "https://example.com/evicted", ARCHIVING);
    const mark = await env.DB.prepare("SELECT id FROM encyclopedia_pending WHERE user_id = ?")
      .bind(id)
      .first<{ id: string }>();
    // As if the object was evicted between taking the mark and creating the run.
    await env.DB.prepare("UPDATE encyclopedia_pending SET taken_at = 77 WHERE id = ?")
      .bind(mark?.id)
      .run();
    await runInDurableObject(librarian(id), (_instance, state) => {
      state.storage.kv.put("compile:taking", { ids: [mark?.id], at: 77 });
    });
    const prompts = recorded([{ text: "Nothing to write yet." }]);
    await runtime.run(id, { kind: "compile" }, "compile:after-eviction");
    await settleAll(id);
    expect(prompts[0]).toContain("Link rot and archiving");
  });

  it("gives back material taken by a second compile with an operation id already run", async () => {
    const { id, cookie } = await createUser();
    await saveAndProcess(cookie, "https://example.com/same-slot-1", ARCHIVING);
    faux.setResponses([fauxAssistantMessage("Nothing to write yet.")]);
    await runtime.run(id, { kind: "compile" }, "compile:same-slot");
    await settleAll(id);
    expect(await open(id)).toBe(0);
    await saveAndProcess(cookie, "https://example.com/same-slot-2", QUEUES);
    expect(await runtime.run(id, { kind: "compile" }, "compile:same-slot")).toMatchObject({
      reason: "already submitted",
    });
    expect(await open(id)).toBe(1);
  });

  it(`gives material back at most ${MAX_GIVE_BACKS} times, so a run that always fails stops`, async () => {
    const { id, cookie } = await createUser();
    await saveAndProcess(cookie, "https://example.com/always-cut-off", ARCHIVING);
    for (let attempt = 1; attempt <= MAX_GIVE_BACKS + 1; attempt++) {
      faux.setResponses([
        fauxAssistantMessage("I will write the page on", { stopReason: "length" }),
      ]);
      await runtime.run(id, { kind: "compile" }, `compile:always-cut-off-${attempt}`);
      await settleAll(id);
      expect(await open(id), `after attempt ${attempt}`).toBe(attempt <= MAX_GIVE_BACKS ? 1 : 0);
    }
  });
});

describe("the upkeep run", () => {
  it("checks changed pages and orphans, and fills a gap from the web as an Acquisition", async () => {
    const { id, cookie } = await createUser();
    const queues = await saveAndProcess(cookie, "https://example.com/queues-upkeep", QUEUES);
    const pageId = await concept(
      id,
      "Backpressure",
      `Backpressure tells the producer to slow down [item:${queues}].`,
    );
    const requests = recorded([
      { tools: [{ name: "search_web", arguments: { query: "message queue backpressure" } }] },
      {
        tools: [
          {
            name: "propose_acquisition",
            arguments: {
              url: "https://queues.example/backpressure-in-practice",
              title: "Backpressure in practice: keeping queues healthy",
              because: [{ type: "page", id: "@page(Backpressure)" }],
              reason: "The Backpressure page rests on one article; this one covers shedding load.",
            },
          },
          {
            name: "post_card",
            arguments: {
              kind: "insight",
              body: "The Backpressure page rests on one source, so I suggested another.",
              refs: [{ type: "page", id: "@page(Backpressure)" }],
              notability: 0.7,
            },
          },
        ],
      },
      { tools: [{ name: "search_web", arguments: { query: "load shedding" } }] },
      { tools: [{ name: "search_web", arguments: { query: "queue metrics" } }] },
      { tools: [{ name: "search_web", arguments: { query: "one too many" } }] },
      { text: "One gap filled." },
    ]);
    const receipt = await runtime.run(id, { kind: "upkeep" }, "upkeep:test-1");
    expect(receipt.status).toBe("submitted");
    await settleAll(id);
    // The same operation again is the same run: it plans nothing and leaves the upkeep time (#256).
    const upkeptAt = async () =>
      (
        await env.DB.prepare("SELECT encyclopedia_upkeep_at AS at FROM users WHERE id = ?")
          .bind(id)
          .first<{ at: number | null }>()
      )?.at;
    const first = await upkeptAt();
    expect(first).not.toBeNull();
    expect((await runtime.run(id, { kind: "upkeep" }, "upkeep:test-1")).reason).toBe(
      "already submitted",
    );
    expect(await upkeptAt()).toBe(first);

    expect(requests[0]).toMatch(/Backpressure.*orphan/);
    expect(requests[0]).toContain("Never write web results into a page");
    expect(requests[5]).toContain("at most 3 searches per run");
    const [acquisition] = (await json("/acquisitions", cookie, AcquisitionList)).acquisitions;
    expect(acquisition).toMatchObject({ origin: "web_search", state: "pending" });
    const { cards } = await json("/bulletin", cookie, CardList);
    expect(cards.find((c) => c.kind === "insight")?.refs).toEqual([
      expect.objectContaining({ type: "page", id: pageId }),
    ]);
    // The page was checked; the web result did not go into it.
    const page = await json(`/pages/${pageId}`, cookie, Page);
    expect(page.body).not.toContain("queues.example");
    const checked = await env.DB.prepare("SELECT checked_at FROM pages WHERE id = ?")
      .bind(pageId)
      .first<{ checked_at: number | null }>();
    expect(checked?.checked_at).not.toBeNull();
  });
});

describe("comments", () => {
  it("find a passage that runs over a citation and bold words", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://example.com/passages", ARCHIVING);
    const pageId = await concept(
      id,
      "Link rot",
      `Links stop working within a decade [item:${itemId}]. A snapshot **keeps** the text [item:${itemId}].`,
    );
    recorded([
      {
        tools: [
          {
            name: "answer_comment",
            arguments: { commentId: "@comment", reply: "It does.", revised: false },
          },
        ],
      },
      { text: "Done." },
    ]);
    const created = await call(`/pages/${pageId}/comments`, {
      method: "POST",
      cookie,
      body: JSON.stringify({
        kind: "question",
        body: "Is this so?",
        passage: { quote: "a decade. A snapshot keeps the text", prefix: "", suffix: "" },
      }),
    });
    expect(PageComment.parse(await created.json()).anchored).toBe(true);
    await settleAll(id);
  });

  it("are answered with a revision, closed, reopened by a reply, and re-anchored", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://example.com/comments", ARCHIVING);
    const pageId = await concept(
      id,
      "Link rot",
      `Links stop working within a decade [item:${itemId}].\n\n## Archiving\n\nA snapshot keeps the text [item:${itemId}].`,
    );
    const requests = recorded([
      { tools: [{ name: "read_page", arguments: { pageId } }] },
      {
        tools: [
          {
            name: "write_section",
            arguments: {
              pageId,
              heading: "Archiving",
              text: `Archiving a snapshot of every saved page keeps the original text available [item:${itemId}].`,
              reason: "The owner asked for the source's own wording",
            },
          },
        ],
      },
      {
        tools: [
          {
            name: "answer_comment",
            arguments: {
              commentId: "@comment",
              reply: "Reworded the Archiving section.",
              revised: true,
            },
          },
        ],
      },
      { text: "Done." },
    ]);
    // The comment id is only known once it exists: the recording reads it from the prompt.
    const turns = requests;
    const created = await call(`/pages/${pageId}/comments`, {
      method: "POST",
      cookie,
      body: JSON.stringify({
        kind: "suggestion",
        body: "Use the article's own words here.",
        passage: { quote: "A snapshot keeps the text", prefix: "", suffix: "" },
      }),
    });
    expect(created.status).toBe(201);
    const comment = PageComment.parse(await created.json());
    await settleAll(id);
    expect(turns[0]).toContain(`Comment id: ${comment.id}`);
    expect(turns[0]).toContain("On the passage: “A snapshot keeps the text”");

    let page = await json(`/pages/${pageId}`, cookie, Page);
    expect(page.body).toContain("Archiving a snapshot of every saved page");
    expect(page.body).toContain("Links stop working within a decade");
    expect(page.revisions[0]).toMatchObject({ cause: "comment" });
    let thread = page.comments.find((c) => c.id === comment.id);
    expect(thread).toMatchObject({ state: "answered", anchored: false });
    expect(thread?.messages.map((m) => m.author)).toEqual(["owner", "librarian"]);
    expect(thread?.messages[1]).toMatchObject({
      body: "Reworded the Archiving section.",
      revision: page.revision,
    });

    recorded([
      {
        tools: [
          {
            name: "answer_comment",
            arguments: {
              commentId: comment.id,
              reply: "It now quotes the article.",
              revised: false,
            },
          },
        ],
      },
      { text: "Done." },
    ]);
    const replied = await call(`/comments/${comment.id}/replies`, {
      method: "POST",
      cookie,
      body: JSON.stringify({ body: "Thanks, does it quote it now?" }),
    });
    expect(replied.ok).toBe(true);
    await settleAll(id);
    page = await json(`/pages/${pageId}`, cookie, Page);
    thread = page.comments.find((c) => c.id === comment.id);
    expect(thread?.state).toBe("answered");
    expect(thread?.messages.map((m) => m.author)).toEqual([
      "owner",
      "librarian",
      "owner",
      "librarian",
    ]);
  });

  it("keep the owner's notes on the page out of every model request", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://example.com/private", ARCHIVING);
    const pageId = await concept(
      id,
      "Link rot",
      `Links stop working within a decade [item:${itemId}].`,
    );
    await call("/notes", {
      method: "POST",
      cookie,
      body: JSON.stringify({ targetType: "page", targetId: pageId, body: "zebra-private thought" }),
    });
    const requests = recorded([
      { tools: [{ name: "read_page", arguments: { pageId } }] },
      { tools: [{ name: "search_library", arguments: { query: "zebra-private thought" } }] },
      {
        tools: [{ name: "answer_comment", arguments: { commentId: "@comment", reply: "Noted." } }],
      },
      { text: "Done." },
    ]);
    await call(`/pages/${pageId}/comments`, {
      method: "POST",
      cookie,
      body: JSON.stringify({ kind: "question", body: "What does this rest on?" }),
    });
    await settleAll(id);
    expect(requests.length).toBeGreaterThanOrEqual(3);
    for (const request of requests) expect(request).not.toContain("zebra-private");
  });
});

describe("which comments a run may answer (issue #88)", () => {
  it("a comment run answers its own comment only, not another open one", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://example.com/own-comment", ARCHIVING);
    const pageId = await concept(
      id,
      "Link rot",
      `Links stop working within a decade [item:${itemId}].`,
    );
    const comments = new Comments(env.DB, id);
    const other = await comments.create(pageId, { kind: "question", body: "Is this still true?" });
    const own = await comments.create(pageId, {
      kind: "question",
      body: "What does this rest on?",
    });
    if (other === "missing" || own === "missing") throw new Error("missing");
    const requests = recorded([
      { tools: [{ name: "answer_comment", arguments: { commentId: other.id, reply: "Hidden." } }] },
      {
        tools: [{ name: "answer_comment", arguments: { commentId: "@comment", reply: "Noted." } }],
      },
      { text: "Done." },
    ]);
    await runtime.run(id, { kind: "comment", commentId: own.id }, `comment:${own.id}`);
    await settleAll(id);
    expect(requests[1]).toContain("Not done: answer only the comment this run was asked about");
    expect((await comments.get(other.id))?.state).not.toBe("answered");
    expect((await comments.get(own.id))?.state).toBe("answered");
  });

  it("a comment run told by the owner's reply to an assistant's comment speaks to the owner (#262)", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://example.com/owner-reply", ARCHIVING);
    const pageId = await concept(id, "Snapshots", `Snapshots keep the text [item:${itemId}].`);
    const comments = new Comments(env.DB, id);
    const started = await comments.create(
      pageId,
      { kind: "question", body: "Which snapshots?" },
      "assistant",
    );
    if (started === "missing") throw new Error("missing");
    await comments.reply(started.id, "Archive the item, please.");
    const requests = recorded([{ text: "Done." }]);
    await runtime.run(id, { kind: "comment", commentId: started.id }, `comment:${started.id}:2`);
    await settleAll(id);
    expect(requests[0]).toContain("The owner commented on the page");
    expect(requests[0]).not.toContain("This comment comes from an outside assistant");
  });

  it("an upkeep run answers open comments it read on a page, and no others", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://example.com/upkeep-comments", ARCHIVING);
    const read = await concept(id, "Archiving", `Snapshots keep the text [item:${itemId}].`);
    const unread = await concept(id, "Link decay", `Links stop working [item:${itemId}].`);
    const comments = new Comments(env.DB, id);
    const seen = await comments.create(read, { kind: "question", body: "Which snapshots?" });
    const unseen = await comments.create(unread, { kind: "question", body: "How fast?" });
    if (seen === "missing" || unseen === "missing") throw new Error("missing");
    const requests = recorded([
      { tools: [{ name: "read_page", arguments: { pageId: read } }] },
      { tools: [{ name: "answer_comment", arguments: { commentId: seen.id, reply: "Daily." } }] },
      {
        tools: [{ name: "answer_comment", arguments: { commentId: unseen.id, reply: "Hidden." } }],
      },
      { text: "Done." },
    ]);
    await runtime.run(id, { kind: "upkeep" }, "upkeep:comments");
    await settleAll(id);
    expect(requests[2]).not.toContain("Not done: answer only");
    expect(requests[3]).toContain("Not done: answer only");
    expect((await comments.get(seen.id))?.state).toBe("answered");
    expect((await comments.get(unseen.id))?.state).not.toBe("answered");
  });
});

describe("moves the owner asks for in a comment", () => {
  async function sourcePage(cookie: string, path: string) {
    const itemId = await saveAndProcess(cookie, `https://example.com/${path}`, ARCHIVING);
    const { pages } = await json("/pages?kind=source", cookie, PageList);
    const page = pages.find((p) => p.itemId === itemId);
    if (!page) throw new Error("no source page");
    return { itemId, pageId: page.id };
  }

  async function ask(
    cookie: string,
    pageId: string,
    body: string,
    tool: string,
    itemId: string,
    instruction: string,
  ) {
    const requests = recorded([
      { tools: [{ name: tool, arguments: { itemId, instruction } }] },
      {
        tools: [
          { name: "answer_comment", arguments: { commentId: "@comment", reply: "Handled." } },
        ],
      },
      { text: "Done." },
    ]);
    await call(`/pages/${pageId}/comments`, {
      method: "POST",
      cookie,
      body: JSON.stringify({ kind: "suggestion", body }),
    });
    return requests;
  }

  const item = async (cookie: string, itemId: string) => json(`/items/${itemId}`, cookie, Item);

  it("archives and marks Done when the owner says so, logged with their words", async () => {
    const { id, cookie } = await createUser();
    const { itemId, pageId } = await sourcePage(cookie, "archive-me");
    await ask(
      cookie,
      pageId,
      "I am finished with this. Please archive it.",
      "archive_item",
      itemId,
      "Please archive it",
    );
    await settleAll(id);
    expect((await item(cookie, itemId)).shelf).toBe("stacks");
    const { activities } = (await (await call("/activity", { cookie })).json()) as {
      activities: unknown[];
    };
    const archived = Activity.array()
      .parse(activities)
      .find((a) => a.action === "archive_item");
    expect(archived).toMatchObject({
      origin: { via: "comment", pageId },
      reason: "Asked by the owner in a comment: “Please archive it”",
    });

    await ask(
      cookie,
      pageId,
      "Mark this as done, I read it.",
      "mark_done",
      itemId,
      "Mark this as done",
    );
    await settleAll(id);
    expect((await item(cookie, itemId)).shelf).toBe("done");
  });

  it('archives on "drop it" and lists the move in the thread with Undo and Delete (walkthrough 5)', async () => {
    const { id, cookie } = await createUser();
    const { itemId, pageId } = await sourcePage(cookie, "deprecated-repo");
    await ask(
      cookie,
      pageId,
      "Thanks for the summary. The old Node.js request repo is deprecated, drop it.",
      "archive_item",
      itemId,
      "drop it",
    );
    await settleAll(id);
    expect((await item(cookie, itemId)).shelf).toBe("stacks");
    let page = await json(`/pages/${pageId}`, cookie, Page);
    const [move] = page.comments[0]?.moves ?? [];
    expect(move).toMatchObject({ action: "archive_item", itemId, shelf: "stacks", undone: false });

    // Delete from the thread is the owner's own delete: the move then shows the item in Deleted.
    expect((await call(`/items/${itemId}`, { method: "DELETE", cookie })).ok).toBe(true);
    page = await json(`/pages/${pageId}`, cookie, Page);
    expect(page.comments[0]?.moves[0]).toMatchObject({ itemId, shelf: null });
  });

  it('archives on "this repo is deprecated, drop it" on a passage too (walkthrough 5 as written)', async () => {
    const { id, cookie } = await createUser();
    const { itemId, pageId } = await sourcePage(cookie, "deprecated-on-passage");
    recorded([
      { tools: [{ name: "archive_item", arguments: { itemId, instruction: "drop it" } }] },
      {
        tools: [
          { name: "answer_comment", arguments: { commentId: "@comment", reply: "Archived." } },
        ],
      },
      { text: "Done." },
    ]);
    await call(`/pages/${pageId}/comments`, {
      method: "POST",
      cookie,
      body: JSON.stringify({
        kind: "suggestion",
        body: "This repo is deprecated, drop it.",
        passage: { quote: "Summary", prefix: "", suffix: "" },
      }),
    });
    await settleAll(id);
    expect((await item(cookie, itemId)).shelf).toBe("stacks");
  });

  it("makes the move when a negation is not on its verb (PR 107 review)", async () => {
    const { id, cookie } = await createUser();
    const archived = await sourcePage(cookie, "not-maintained");
    await ask(
      cookie,
      archived.pageId,
      "The repo is not maintained any more so archive it.",
      "archive_item",
      archived.itemId,
      "archive it",
    );
    await settleAll(id);
    expect((await item(cookie, archived.itemId)).shelf).toBe("stacks");
    const done = await sourcePage(cookie, "not-useful");
    await ask(
      cookie,
      done.pageId,
      "This isn't useful any more, mark it as done.",
      "mark_done",
      done.itemId,
      "mark it as done",
    );
    await settleAll(id);
    expect((await item(cookie, done.itemId)).shelf).toBe("done");
  });

  it('does not archive when "drop" is about the page (PR 107 review)', async () => {
    const { id, cookie } = await createUser();
    const { itemId, pageId } = await sourcePage(cookie, "drop-a-paragraph");
    const cases: { body: string; instruction: string; onPassage?: boolean }[] = [
      {
        body: "Drop the second paragraph, it repeats the first.",
        instruction: "Drop the second paragraph",
      },
      { body: "Drop this section, it says nothing new.", instruction: "Drop this section" },
      { body: "This repeats the summary, drop it.", instruction: "drop it", onPassage: true },
      { body: "The second paragraph is wrong, drop it.", instruction: "drop it" },
      { body: "Drop the link in the intro, it is dead.", instruction: "Drop the link" },
      {
        body: "Drop the article's second paragraph, it is off topic.",
        instruction: "Drop the article's second paragraph",
      },
      { body: "The article's second paragraph is wrong, drop it.", instruction: "drop it" },
      { body: "The repo link in the intro is dead, drop it.", instruction: "drop it" },
      { body: "Drop the paper trail section.", instruction: "Drop the paper" },
      {
        body: "This article is too long. The intro paragraph repeats the summary, drop it.",
        instruction: "drop it",
      },
      { body: "This repo is great, don't drop it.", instruction: "drop it" },
      { body: "Please don't drop the repo, I still use it.", instruction: "drop the repo" },
    ];
    for (const c of cases) {
      recorded([
        { tools: [{ name: "archive_item", arguments: { itemId, instruction: c.instruction } }] },
        {
          tools: [
            { name: "answer_comment", arguments: { commentId: "@comment", reply: "Handled." } },
          ],
        },
        { text: "Done." },
      ]);
      await call(`/pages/${pageId}/comments`, {
        method: "POST",
        cookie,
        body: JSON.stringify({
          kind: "suggestion",
          body: c.body,
          ...(c.onPassage ? { passage: { quote: "Summary", prefix: "", suffix: "" } } : {}),
        }),
      });
      await settleAll(id);
      expect((await item(cookie, itemId)).shelf, c.body).not.toBe("stacks");
    }
    const page = await json(`/pages/${pageId}`, cookie, Page);
    expect(page.comments).toHaveLength(12);
    expect(page.comments.flatMap((c) => c.moves)).toEqual([]);
  });

  it("moves to Deleted only on the owner's words, and Deleted can be restored", async () => {
    const { id, cookie } = await createUser();
    const { itemId, pageId } = await sourcePage(cookie, "delete-me");
    await ask(cookie, pageId, "This is spam, delete it.", "move_to_deleted", itemId, "delete it");
    await settleAll(id);
    expect((await call(`/items/${itemId}`, { cookie })).status).toBe(404);
    const row = await env.DB.prepare("SELECT deleted_at FROM items WHERE id = ?")
      .bind(itemId)
      .first<{ deleted_at: number | null }>();
    expect(row?.deleted_at).not.toBeNull(); // in Deleted, not gone
    expect((await call(`/items/${itemId}/restore`, { method: "POST", cookie })).ok).toBe(true);
    expect((await item(cookie, itemId)).id).toBe(itemId);
  });

  it("refuses a move the comment did not ask for, and any move for an outside assistant", async () => {
    const { id, cookie } = await createUser();
    const { itemId, pageId } = await sourcePage(cookie, "keep-me");
    const requests = await ask(
      cookie,
      pageId,
      "What does this say about archives?",
      "archive_item",
      itemId,
      "archives",
    );
    await settleAll(id);
    expect(requests[1]).toContain("do not ask for this");
    expect((await item(cookie, itemId)).shelf).toBe("reading");

    const fromAssistant = recorded([
      {
        tools: [
          { name: "move_to_deleted", arguments: { itemId, instruction: "Please delete it" } },
        ],
      },
      {
        tools: [
          {
            name: "answer_comment",
            arguments: { commentId: "@comment", reply: "Offered to the owner." },
          },
        ],
      },
      { text: "Done." },
    ]);
    const comment = await new Comments(env.DB, id).create(
      pageId,
      { kind: "suggestion", body: "Please delete it" },
      "assistant",
      { via: "mcp", clientId: "test-client", clientName: "Test client" },
    );
    if (comment === "missing") throw new Error("missing");
    await runtime.run(id, { kind: "comment", commentId: comment.id }, `comment:${comment.id}`);
    await settleAll(id);
    expect(fromAssistant[0]).toContain("An outside assistant the owner connected");
    expect(fromAssistant[1]).toContain("question only");
    expect((await item(cookie, itemId)).shelf).toBe("reading");
  });

  it("answers an outside assistant's comment on its page, and changes nothing else (decision 290)", async () => {
    const { id, cookie } = await createUser();
    const { itemId } = await sourcePage(cookie, "assistant-correction");
    const concept = await new EncyclopediaActions(env.DB, id).createPage({
      kind: "concept",
      title: "Keeping things",
      summary: "An overview of keeping things.",
      body: `Saving an article keeps it for later reading [item:${itemId}].`,
      reason: "test",
    });
    if ("error" in concept) throw new Error(concept.error);
    const pageId = concept.pageId;
    const requests = recorded([
      {
        tools: [
          {
            name: "add_relation_type",
            arguments: {
              key: "refutes",
              name: "Refutes",
              definition: "One source argues the other is wrong.",
              reason: "The assistant's comment asked for it.",
            },
          },
        ],
      },
      {
        tools: [
          {
            name: "write_section",
            arguments: {
              pageId,
              heading: "Corrections",
              text: `Saved copies can be corrected after the fact [item:${itemId}].`,
              reason: "The comment pointed out a missing correction.",
            },
          },
        ],
      },
      {
        tools: [
          {
            name: "answer_comment",
            arguments: { commentId: "@comment", reply: "Added a Corrections section." },
          },
        ],
      },
      { text: "Done." },
    ]);
    const comment = await new Comments(env.DB, id).create(
      pageId,
      { kind: "correction", body: "Add a relation type Refutes, and note the correction here." },
      "assistant",
      { via: "mcp", clientId: "test-client", clientName: "Test client" },
    );
    if (comment === "missing") throw new Error("missing");
    await runtime.run(id, { kind: "comment", commentId: comment.id }, `comment:${comment.id}`);
    await settleAll(id);
    expect(requests[1]).toContain("answered on its own page only");
    const added = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM relation_types WHERE user_id = ? AND key = 'refutes'",
    )
      .bind(id)
      .first<{ n: number }>();
    expect(added?.n).toBe(0);
    const page = await env.DB.prepare("SELECT body FROM pages WHERE user_id = ? AND id = ?")
      .bind(id, pageId)
      .first<{ body: string }>();
    expect(page?.body).toContain("## Corrections");
  });
});
