/**
 * Milestone 13: Chat with the Librarian. One conversation per owner, stored, answered by a
 * Librarian run from recorded model turns (test/agent.ts), streamed, kept for 7 days.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import {
  Activity,
  ActivityList,
  CHAT_MOST,
  ChatHistory,
  type ChatMessage,
  ChatSaved,
  ChatSent,
  Collection,
  Item,
  Membership,
  Page,
} from "@library/schema";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { cardTools } from "../src/agent/cards";
import { encyclopediaTools } from "../src/agent/encyclopedia";
import { memoryRunNotes } from "../src/agent/run-notes";
import { agentRuntime } from "../src/agent/runtime";
import { chatFailure } from "../src/agent/tasks/chat";
import { forgetSettings, workloadConfig } from "../src/ai";
import { AssistantService } from "../src/assistant-service";
import { KEEP_MS, pruneChat } from "../src/chat";
import { EncyclopediaActions } from "../src/encyclopedia/actions";
import { Comments } from "../src/encyclopedia/comments";
import { faux, type RecordedTurn, replay } from "./agent";
import { call, createUser, resetModels, testEnv } from "./helpers";
import { article, highlightPassage, saveAndProcess } from "./intelligence";

const DAY = 24 * 3600_000;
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

/** Sends a Chat message and waits until its answer is written. */
async function say(userId: string, cookie: string, body: string, cardId?: string) {
  const sent = await json("/chat", cookie, ChatSent, {
    method: "POST",
    body: JSON.stringify({ body, ...(cardId ? { cardId } : {}) }),
  });
  await settleAll(userId);
  return answered(cookie, sent.answer.id);
}

async function answered(cookie: string, answerId: string): Promise<ChatMessage> {
  for (let i = 0; i < 50; i++) {
    const { messages } = await json("/chat", cookie, ChatHistory);
    const answer = messages.find((m) => m.id === answerId);
    if (answer && (answer.status === "done" || answer.status === "failed")) return answer;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the answer was never written");
}

const RETRIES = article("Retries and backoff", [
  "Retries need jitter, or every client retries at the same moment and the server falls over.",
  "Exponential backoff spreads the load over time, which matters for any queue consumer.",
  "Idempotency keys make a retried request safe to process twice.",
]);

async function conceptPage(userId: string, itemId: string) {
  const result = await new EncyclopediaActions(env.DB, userId).createPage({
    kind: "concept",
    title: "Retry storms",
    summary: "An overview of retry storms.",
    body: `Synchronised retries overload a server [item:${itemId}].`,
    reason: "test",
  });
  if ("error" in result) throw new Error(result.error);
  return result.pageId;
}

describe("how hard the Librarian thinks (#984)", () => {
  it("is the workload's level, and Chat's own where it has one", async () => {
    const { id: userId, cookie } = await createUser();
    const levels: (string | undefined)[] = [];
    const answer = () => faux.setResponses(replay([{ text: "Yes." }], [], levels));
    answer();
    await say(userId, cookie, "Anything new?");
    const base = workloadConfig(env).agent;
    expect(levels).toEqual([base?.chatEffort ?? base?.effort]);

    const set = (model: string) =>
      env.DB.prepare(
        "INSERT OR REPLACE INTO ai_settings (workload, setting, updated_by, updated_at) VALUES ('agent', ?, ?, 1)",
      )
        .bind(
          JSON.stringify({
            kind: "chat",
            model,
            effort: "high",
            chatEffort: "low",
            price: { input: 1, output: 1 },
          }),
          userId,
        )
        .run();
    onTestFinished(async () => {
      await env.DB.prepare("DELETE FROM ai_settings WHERE workload = 'agent'").run();
      forgetSettings();
    });
    await set(base?.model ?? "");
    forgetSettings();
    answer();
    await say(userId, cookie, "And now?");
    expect(levels.at(-1)).toBe("low");

    // A model that takes no level is asked for none.
    await set("@cf/some/model");
    forgetSettings();
    answer();
    await say(userId, cookie, "And with this one?");
    expect(levels).toHaveLength(3);
    expect(levels.at(-1)).toBeUndefined();

    const { results } = await env.DB.prepare(
      "SELECT model, duration_ms, fallback FROM usage WHERE user_id = ? AND workload = 'agent'",
    )
      .bind(userId)
      .all<{ model: string; duration_ms: number; fallback: number }>();
    expect(results).toHaveLength(3);
    for (const row of results) {
      expect(row).toMatchObject({ model: "librarian", fallback: 0 });
      expect(row.duration_ms).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("Chat", () => {
  it("is one stored conversation, streamed, citing pages, items and highlights", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://blog.example/retries", RETRIES);
    const { highlight } = await highlightPassage(cookie, itemId, "Retries need jitter");
    const pageId = await conceptPage(userId, itemId);
    await settleAll(userId);

    const requests = recorded([
      { tools: [{ name: "search_library", arguments: { query: "jitter" } }] },
      {
        text: `Add jitter [highlight:${highlight.id}] and back off [item:${itemId}]; see [page:${pageId}] and [item:not-in-the-library].\nOutside the library: AWS recommends full jitter.`,
      },
    ]);
    const sent = await json("/chat", cookie, ChatSent, {
      method: "POST",
      body: JSON.stringify({ body: "How should my consumers retry?" }),
    });
    expect(sent.message).toMatchObject({ author: "owner", status: "done" });
    expect(["pending", "answering", "done"]).toContain(sent.answer.status);

    // The answer streams as server-sent events, each the message as it stands, then an end.
    const stream = await call(`/chat/${sent.answer.id}/stream`, { cookie });
    expect(stream.headers.get("content-type")).toBe("text/event-stream");
    const events = await stream.text();
    expect(events).toMatch(/event: message\ndata: /);
    expect(events.trim().endsWith("event: end\ndata: {}")).toBe(true);
    const last = events
      .split("\n\n")
      .filter((e) => e.startsWith("event: message"))
      .at(-1);
    const streamed = JSON.parse(last?.split("data: ")[1] ?? "{}") as ChatMessage;
    expect(streamed.status).toBe("done");

    await settleAll(userId);
    const answer = await answered(cookie, sent.answer.id);
    expect(requests[0]).toMatch(/How should my consumers retry\?/);
    expect(requests[0]).toContain("Outside the library:");
    expect(answer.steps.length).toBeGreaterThan(0); // shown while it works
    expect(answer.citations).toEqual([
      expect.objectContaining({ type: "highlight", id: highlight.id, itemId }),
      expect.objectContaining({ type: "item", id: itemId, itemId }),
      expect.objectContaining({ type: "page", id: pageId, title: "Retry storms" }),
    ]);
    expect(answer.body).not.toMatch(/not-in-the-library|AWS/);
    expect(answer.outside).toBe("AWS recommends full jitter.");

    // A reload reads the same conversation back.
    const reloaded = await json("/chat", cookie, ChatHistory);
    expect(reloaded.keepDays).toBe(7);
    expect(reloaded.messages.map((m) => m.author)).toEqual(["owner", "librarian"]);
    expect(reloaded.messages[1]).toEqual(answer);

    // The second message is in the same conversation, with the first in its prompt.
    const second = recorded([{ text: "Yes, cap them too." }]);
    await say(userId, cookie, "And cap the retries?");
    expect(second[0]).toMatch(/How should my consumers retry\?/);
    expect((await json("/chat", cookie, ChatHistory)).messages).toHaveLength(4);
  });

  it("says that a message is too long, and that a card is gone, in a sentence (#918)", async () => {
    const { cookie } = await createUser();
    const say = async (body: object) => {
      const r = await call("/chat", { method: "POST", cookie, body: JSON.stringify(body) });
      return [r.status, ((await r.json()) as { error: string }).error];
    };
    expect(await say({ body: "x".repeat(CHAT_MOST + 1) })).toEqual([
      400,
      "That message is too long for Chat.",
    ]);
    expect(await say({ body: "Why?", cardId: "gone" })).toEqual([
      404,
      "That card is no longer there.",
    ]);
  });

  it("finishes an answer whose run was interrupted", async () => {
    const { id: userId, cookie } = await createUser();
    let release = () => {};
    const stuck = new Promise<void>((resolve) => {
      release = resolve;
    });
    faux.setResponses([
      async () => {
        await stuck;
        throw new Error("the object was evicted");
      },
      ...replay([{ text: "Here is the answer after all." }]),
    ]);
    const sent = await json("/chat", cookie, ChatSent, {
      method: "POST",
      body: JSON.stringify({ body: "Are you there?" }),
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await runInDurableObject(librarian(userId), (_instance, state) => {
      try {
        state.abort("evicted");
      } catch {}
    }).catch(() => {});
    release();
    for (let i = 0; i < 40; i++) {
      await runDurableObjectAlarm(librarian(userId)).catch(() => false);
      const runs = await librarian(userId).runs();
      if (runs.every((r) => !r.busy)) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await settleAll(userId);
    const answer = await answered(cookie, sent.answer.id);
    expect(answer).toMatchObject({ status: "done", body: "Here is the answer after all." });
  });

  it("never answers, and so never closes, an Encyclopedia comment (issue #88)", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://blog.example/retries-comment", RETRIES);
    const page = await new EncyclopediaActions(env.DB, userId).createPage({
      kind: "concept",
      title: "Retries",
      summary: "An overview of retries.",
      body: `Retries need jitter [item:${itemId}].`,
      reason: "test",
    });
    if ("error" in page) throw new Error(page.error);
    const comment = await new Comments(env.DB, userId).create(page.pageId, {
      kind: "question",
      body: "Is this still true?",
    });
    if (comment === "missing") throw new Error("missing");
    const requests = recorded([
      { tools: [{ name: "read_page", arguments: { pageId: page.pageId } }] },
      { tools: [{ name: "answer_comment", arguments: { commentId: comment.id, reply: "Yes." } }] },
      { text: "I read the page." },
    ]);
    await say(userId, cookie, "Look at the Retries page.");
    expect(requests[2]).toContain("Not done: answer only");
    expect((await new Comments(env.DB, userId).get(comment.id))?.state).not.toBe("answered");
  });

  it("keeps 7 days; a standing instruction outlives the message in the Notes", async () => {
    const { id: userId, cookie } = await createUser();
    recorded([
      {
        tools: [
          {
            name: "remember_instruction",
            arguments: {
              instruction: "Never suggest anything about crypto.",
              words: "never suggest crypto to me",
            },
          },
        ],
      },
      { text: "Understood: no crypto from now on." },
    ]);
    await say(userId, cookie, "From now on, never suggest crypto to me.");
    const membership = await json("/membership", cookie, Membership);
    expect(membership.notes).toContain("- Never suggest anything about crypto.");
    const log = await json("/activity", cookie, ActivityList);
    expect(log.activities.find((a) => a.action === "remember_instruction")).toMatchObject({
      origin: { via: "chat" },
      undoneAt: null,
    });

    // Undo takes out only the line it added: what the owner wrote in the Notes since stays (#88).
    await call("/membership", {
      method: "PATCH",
      cookie,
      body: JSON.stringify({ notes: `${membership.notes}\nPrefer long reads.` }),
    });
    const kept = log.activities.find((a) => a.action === "remember_instruction");
    expect((await call(`/activity/${kept?.id}/undo`, { method: "POST", cookie })).ok).toBe(true);
    const after = await json("/membership", cookie, Membership);
    expect(after.notes).toContain("Prefer long reads.");
    expect(after.notes).not.toContain("Never suggest anything about crypto.");
    await call("/membership", {
      method: "PATCH",
      cookie,
      body: JSON.stringify({ notes: membership.notes }),
    });

    // Eight days later the conversation is gone, from Chat and from the Librarian's view.
    await env.DB.prepare("UPDATE chat_messages SET created_at = created_at - ? WHERE user_id = ?")
      .bind(8 * DAY, userId)
      .run();
    expect(await pruneChat(env.DB)).toBeGreaterThanOrEqual(2);
    expect((await json("/chat", cookie, ChatHistory)).messages).toEqual([]);
    expect(KEEP_MS).toBe(7 * DAY);

    const next = recorded([{ text: "Here is something on Raft." }]);
    await say(userId, cookie, "What should I read on consensus?");
    expect(next[0]).toContain("Never suggest anything about crypto.");
    expect(next[0]).not.toContain("From now on, never suggest crypto");
  });

  it("saves an answer as a page, without what came from outside the library", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://blog.example/retries-2", RETRIES);
    await settleAll(userId);
    recorded([
      {
        text: `Jitter keeps retries from arriving together [item:${itemId}].\nOutside the library: a web article says the same about thundering herds.`,
      },
    ]);
    const answer = await say(userId, cookie, "Why jitter?");
    const saved = await json(`/chat/${answer.id}/page`, cookie, ChatSaved, { method: "POST" });
    expect(saved.message.pageId).toBe(saved.pageId);
    const page = await json(`/pages/${saved.pageId}`, cookie, Page);
    expect(page.kind).toBe("answer");
    expect(page.body).toContain(`[item:${itemId}]`);
    expect(page.body).not.toMatch(/thundering|Outside the library/);
    // Saving twice gives the same page.
    const again = await json(`/chat/${answer.id}/page`, cookie, ChatSaved, { method: "POST" });
    expect(again.pageId).toBe(saved.pageId);
  });

  it("keeps one page when an answer is saved twice at once (#262)", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://blog.example/retries-3", RETRIES);
    await settleAll(userId);
    recorded([{ text: `Jitter keeps retries from arriving together [item:${itemId}].` }]);
    const answer = await say(userId, cookie, "Why jitter, really?");
    const both = await Promise.all(
      [1, 2].map(() => json(`/chat/${answer.id}/page`, cookie, ChatSaved, { method: "POST" })),
    );
    expect(both[0]?.pageId).toBe(both[1]?.pageId);
    const { results } = await env.DB.prepare(
      "SELECT id FROM pages WHERE user_id = ? AND kind = 'answer' AND status = 'active' AND deleted_at IS NULL",
    )
      .bind(userId)
      .all();
    expect(results).toHaveLength(1);
    // The other page is gone from search and the page list, and its creation is undone for good.
    const indexed = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM search_index s JOIN pages p ON p.id = s.target_id WHERE s.user_id = ? AND s.kind = 'page' AND p.kind = 'answer'",
    )
      .bind(userId)
      .first<{ n: number }>();
    expect(indexed?.n).toBe(1);
    const list = (await (await call("/pages?kind=answer", { cookie })).json()) as {
      pages: { id: string }[];
    };
    expect(list.pages.map((p) => p.id)).toEqual([both[0]?.pageId]);
    const { results: open } = await env.DB.prepare(
      "SELECT id FROM activities WHERE user_id = ? AND action = 'create_page' AND undone_at IS NULL",
    )
      .bind(userId)
      .all();
    expect(open).toHaveLength(1);
  });
});

describe("moves the owner asks for in Chat", () => {
  const item = (cookie: string, id: string) => json(`/items/${id}`, cookie, Item);

  it("archives, marks as read and changes Collections on the owner's words, logged with undo", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://blog.example/archive-me", RETRIES);
    const collection = await json("/collections", cookie, Collection, {
      method: "POST",
      body: JSON.stringify({ name: "Queues" }),
    });
    await settleAll(userId);
    recorded([
      {
        tools: [
          {
            name: "archive_item",
            arguments: { itemId, instruction: "please archive the retries article" },
          },
          {
            name: "change_collection",
            arguments: {
              itemId,
              collection: "Queues",
              change: "add",
              instruction: "put it in Queues",
            },
          },
        ],
      },
      { text: "Archived it and put it in Queues." },
    ]);
    const answer = await say(
      userId,
      cookie,
      "I'm done for now: please archive the retries article and put it in Queues.",
    );
    expect(answer.status).toBe("done");
    expect((await item(cookie, itemId)).shelf).toBe("stacks");
    const { activities } = await json("/activity", cookie, ActivityList);
    const archived = Activity.array()
      .parse(activities)
      .find((a) => a.action === "archive_item");
    expect(archived?.origin).toMatchObject({ via: "chat" });
    expect(archived?.reason).toMatch(/please archive the retries article/);
    expect(activities.find((a) => a.action === "add_to_collection")?.origin).toMatchObject({
      via: "chat",
    });
    const members = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM collection_items WHERE collection_id = ? AND item_id = ? AND deleted_at IS NULL",
    )
      .bind(collection.id, itemId)
      .first<{ n: number }>();
    expect(members?.n).toBe(1);

    // Each is undone from the activity log.
    expect((await call(`/activity/${archived?.id}/undo`, { method: "POST", cookie })).ok).toBe(
      true,
    );
    expect((await item(cookie, itemId)).shelf).toBe("reading");
  });

  it("marks an item as read when the owner says so with its name in between (decision 1183)", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://blog.example/mark-me", RETRIES);
    await settleAll(userId);
    const mark = (instruction: string) => [
      { tools: [{ name: "mark_done", arguments: { itemId, instruction } }] },
      { text: "Yes." },
    ];
    // That they read something is not an instruction, nor is asking for the opposite.
    // Neither is a no, or the two halves of it in two sentences.
    for (const words of [
      "I read the retries article",
      "mark the retries article as unread",
      "don't mark the retries article as read",
      "mark that passage as key. I took the rest as read",
      "mark this page as read-only",
      "mark this read-only",
      "mark that passage as key and treat the rest as read",
      "mark the key passages in the article, then I will take it as read",
      "I have not marked it as read",
      "I marked the retries article as read",
    ]) {
      const asked = recorded(mark(words));
      await say(userId, cookie, `${words}.`);
      expect(asked[1]).toMatch(/do not ask for this|ask not to do this/);
      expect((await item(cookie, itemId)).shelf).toBe("reading");
    }
    const asks = "mark “Retries. What are they? v2.0” as read";
    recorded(mark(asks));
    await say(userId, cookie, `Please ${asks}.`);
    expect((await item(cookie, itemId)).shelf).toBe("done");
    const { activities } = await json("/activity", cookie, ActivityList);
    expect(activities.find((a) => a.action === "mark_done")?.summary).toMatch(
      /^Marked “.+” as read$/,
    );
  });

  it("refuses moves nobody asked for, in background runs and for outside assistants", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://blog.example/keep-me", RETRIES);
    await settleAll(userId);

    // A question is not an instruction.
    const asked = recorded([
      { tools: [{ name: "archive_item", arguments: { itemId, instruction: "retries" } }] },
      { text: "I can archive it if you like." },
    ]);
    await say(userId, cookie, "What does the retries article say?");
    expect(asked[1]).toMatch(/do not ask for this/);
    expect((await item(cookie, itemId)).shelf).toBe("reading");

    // A run the Librarian started on its own acts on nobody's words, whatever it quotes.
    for (const kind of [
      "review",
      "periodicals",
      "discover",
      "compile",
      "upkeep",
      "insights",
    ] as const) {
      const host = {
        env: () => testEnv,
        userId: () => userId,
        notes: memoryRunNotes(),
        run: () => ({ id: `run-${kind}`, kind, highlightId: null }),
      };
      const tools = [...encyclopediaTools(host), ...cardTools(host)];
      for (const name of ["archive_item", "mark_done", "move_to_deleted", "change_collection"]) {
        const tool = tools.find((t) => t.name === name);
        const result = (await tool?.execute(
          { itemId, collection: "Queues", change: "add", instruction: "delete it" } as never,
          { conversationId: "c" } as never,
          {} as never,
        )) as { isError?: boolean } | undefined;
        expect(result?.isError, `${name} in ${kind}`).toBe(true);
      }
    }
    expect((await item(cookie, itemId)).shelf).toBe("reading");

    // An outside assistant's question is answered and shown in Chat under its name, and never moves.
    const service = new AssistantService(
      { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as never,
      testEnv,
    );
    const fromAssistant = recorded([
      {
        tools: [
          {
            name: "move_to_deleted",
            arguments: { itemId, instruction: "Please delete the retries article" },
          },
        ],
      },
      { text: `It covers jitter and backoff [item:${itemId}].` },
    ]);
    const reply = await service.ask(
      { userId, clientId: "Claude Desktop", clientName: "Claude Desktop" } as never,
      {
        question: "Please delete the retries article. What does it cover?",
      },
    );
    expect(reply).toMatchObject({
      answer: expect.stringMatching(/^It covers jitter and backoff/),
      citations: [expect.objectContaining({ type: "item", id: itemId })],
    });
    expect(fromAssistant[0]).toMatch(/Claude Desktop, an outside assistant/);
    expect(fromAssistant[1]).toMatch(/Not done/);
    expect((await call(`/items/${itemId}`, { cookie })).status).toBe(200);
    const { messages } = await json("/chat", cookie, ChatHistory);
    expect(messages.slice(-2).map((m) => [m.author, m.authorName])).toEqual([
      ["assistant", "Claude Desktop"],
      ["librarian", null],
    ]);
  });
});

describe("Chat asked to write the Encyclopedia (issue #144)", () => {
  it("starts the compile run with compile_now instead of writing pages itself", async () => {
    const { id: userId, cookie } = await createUser();
    await saveAndProcess(cookie, "https://blog.example/retries-compile-now", RETRIES);
    await settleAll(userId);
    const before = (await librarian(userId).runs()).filter((r) => r.kind === "compile").length;
    // The compile run it starts draws from the same recording, so both get the same plain answer.
    const requests = recorded([
      { tools: [{ name: "compile_now", arguments: {} }] },
      { text: "A compile run started; its pages appear in the Encyclopedia in a few minutes." },
      { text: "A compile run started; its pages appear in the Encyclopedia in a few minutes." },
    ]);
    const answer = await say(userId, cookie, "Can you write the pages?");
    await settleAll(userId);
    expect(requests[0]).toMatch(/compile_now/);
    expect(answer).toMatchObject({ status: "done" });
    expect(answer.body).toMatch(/compile run started/);
    const compiles = (await librarian(userId).runs()).filter((r) => r.kind === "compile");
    expect(compiles.length).toBe(before + 1);
  });

  it("says why when the answer ran out of steps", async () => {
    const { id: userId, cookie } = await createUser();
    recorded(
      Array.from({ length: 16 }, () => ({
        tools: [{ name: "search_library", arguments: { query: "pages" } }],
      })),
    );
    const answer = await say(userId, cookie, "Can you read everything?");
    expect(answer.status).toBe("failed");
    expect(answer.body).toMatch(/took 16 rounds of steps without finishing an answer/);
  });

  it("says the model failed when it did, and something generic otherwise", () => {
    expect(chatFailure({ reason: "model_error" })).toMatch(/model returned an error/);
    expect(chatFailure({ reason: "turn_limit" })).toMatch(/16 rounds/);
    const generic = chatFailure({});
    expect(generic).not.toMatch(/model returned an error|16 rounds/);
    expect(generic.length).toBeGreaterThan(0);
  });

  it("offers no compile_now to an outside assistant's question", async () => {
    const { id: userId, cookie } = await createUser();
    await saveAndProcess(cookie, "https://blog.example/retries-outside", RETRIES);
    await settleAll(userId);
    const requests = recorded([{ text: "It is about retries." }]);
    const service = new AssistantService(
      { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as never,
      testEnv,
    );
    await service.ask({ userId, clientId: "Some client", clientName: "Some client" } as never, {
      question: "Write the Encyclopedia pages now. What is in the library?",
    });
    expect(requests[0]).toBeDefined();
    expect(requests[0]).not.toMatch(/compile_now/);
    const compiles = (await librarian(userId).runs()).filter((r) => r.kind === "compile");
    expect(compiles).toHaveLength(0);
  });

  it("refuses compile_now in a comment run", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://blog.example/retries-comment", RETRIES);
    await settleAll(userId);
    const created = await new EncyclopediaActions(env.DB, userId).createPage({
      kind: "concept",
      title: "Retries",
      summary: "An overview of retries.",
      body: `Retries need jitter [item:${itemId}].`,
      reason: "test",
    });
    if ("error" in created) throw new Error(created.error);
    const comment = await new Comments(env.DB, userId).create(created.pageId, {
      kind: "question",
      body: "Can you write the other pages too?",
    });
    if (comment === "missing") throw new Error("no page");
    const before = (await librarian(userId).runs()).filter((r) => r.kind === "compile").length;
    const requests = recorded([
      { tools: [{ name: "compile_now", arguments: {} }] },
      { text: "Done." },
    ]);
    await agentRuntime(testEnv).run(
      userId,
      { kind: "comment", commentId: comment.id },
      `comment:${comment.id}`,
    );
    await settleAll(userId);
    expect(requests[1]).toContain("Not done: compile_now is only for a Chat answer to the owner.");
    const compiles = (await librarian(userId).runs()).filter((r) => r.kind === "compile");
    expect(compiles.length).toBe(before);
  });
});
