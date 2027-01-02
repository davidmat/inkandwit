/**
 * A Chat answer as the member and an outside assistant get it (#994 to #1001): streamed from the
 * Librarian's object, with why it failed or that it was cut, the web pages it names and what it
 * changed; and the day's number, the handle and the one question at a time for assistants.
 */
import { env } from "cloudflare:test";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ChatHistory, ChatMessage, ChatSent } from "@library/schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withOutsideSources } from "../src/agent/answer";
import { expireAnswers } from "../src/agent/answering";
import { agentHost } from "../src/agent/host";
import { memoryRunNotes } from "../src/agent/run-notes";
import { agentRuntime } from "../src/agent/runtime";
import { chatFailure } from "../src/agent/tasks/chat";
import { librarianTools, placeOf } from "../src/agent/tools";
import { AssistantService } from "../src/assistant-service";
import {
  ANSWER_TIMEOUT_MS,
  ASSISTANT_QUESTIONS_A_DAY,
  Chat,
  HISTORY_CHARACTERS,
  history,
} from "../src/chat";
import { EncyclopediaActions } from "../src/encyclopedia/actions";
import { ASSISTANT_COMMENTS_A_DAY } from "../src/encyclopedia/comments";
import { faux, replay } from "./agent";
import { readCounting } from "./counted";
import { call, createUser, resetModels, testEnv } from "./helpers";
import { article, saveAndProcess } from "./intelligence";
import { moveToStore } from "./store-copy";

const librarian = (userId: string) => env.LIBRARIAN.get(env.LIBRARIAN.idFromName(userId));
const recorded = agentHost.provider;
const service = () =>
  new AssistantService(
    { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as never,
    testEnv,
  );
const caller = (userId: string, clientId = "client-1") =>
  ({ userId, clientId, clientName: "Claude" }) as never;

beforeEach(() => {
  resetModels();
  faux.setResponses([]);
});
afterEach(() => {
  if (recorded) agentHost.provider = recorded;
  delete agentHost.askWaitMs;
});

async function settleAll(userId: string) {
  const stub = librarian(userId);
  for (const run of await stub.runs()) await stub.settle(run.id);
}

async function ask(cookie: string, body: string) {
  const sent = await call("/chat", { method: "POST", cookie, body: JSON.stringify({ body }) });
  return ChatSent.parse(await sent.json()).answer.id;
}

async function say(userId: string, cookie: string, body: string): Promise<ChatMessage> {
  const id = await ask(cookie, body);
  await settleAll(userId);
  return (await new Chat(env.DB, userId).message(id)) as ChatMessage;
}

/** A model that writes this many tokens a second. */
function slowModel(tokensPerSecond: number) {
  const slow = fauxProvider({
    provider: "slow",
    models: [{ id: "librarian" }],
    tokensPerSecond,
    tokenSize: { min: 3, max: 6 },
  });
  agentHost.provider = { provider: slow.provider, model: { provider: "slow", id: "librarian" } };
  return slow;
}

const messagesIn = (events: string) =>
  events
    .split("\n\n")
    .filter((e) => e.startsWith("event: message"))
    .map((e) => ChatMessage.parse(JSON.parse(e.split("data: ")[1] ?? "{}")));

describe("the stream of an answer", () => {
  it("comes from the Librarian's object: the database is read at the start and at the end", async () => {
    const { cookie } = await createUser();
    const words = Array.from({ length: 240 }, (_, i) => `word${i}`).join(" ");
    slowModel(60).setResponses([fauxAssistantMessage(words)]);
    const id = await ask(cookie, "Say something long.");
    const from = Date.now();
    const early = await call(`/chat/${id}/stream`, { cookie });
    const { read, end } = readCounting(/^\s*SELECT[\s\S]*FROM chat_messages/);
    try {
      // A second reader comes halfway.
      const late = new Promise<Response>((resolve) =>
        setTimeout(
          () => resolve(call(`/chat/${id}/stream`, { cookie }) as Promise<Response>),
          1500,
        ),
      );
      const [first, second] = await Promise.all([
        early.text().then(messagesIn),
        late.then((r) => r.text()).then(messagesIn),
      ]);
      expect(Date.now() - from).toBeGreaterThan(3000);
      expect(first.filter((m) => m.status === "answering" && m.body).length).toBeGreaterThan(10);
      for (const messages of [first, second])
        expect(messages.at(-1)).toMatchObject({ status: "done", body: words });
      // At two looks a second it would be one for each half of a second and each reader.
      expect(read.length).toBeLessThanOrEqual(10);
    } finally {
      end();
    }
  }, 30_000);

  it("is the stored answer, whole, for a reader who comes after the object let it go", async () => {
    const { id: userId, cookie } = await createUser();
    faux.setResponses([fauxAssistantMessage("All of it.")]);
    const { id } = await say(userId, cookie, "And?");
    expect(await agentRuntime(testEnv).follow(userId, id)).toBeNull();
    const messages = messagesIn(await (await call(`/chat/${id}/stream`, { cookie })).text());
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ status: "done", body: "All of it." });
  });
});

describe("how an answer ended", () => {
  it("says why it failed beside what was written", async () => {
    const { id: userId } = await createUser();
    const chat = new Chat(env.DB, userId);
    const half = (await chat.send("Tell me.")).answer.id;
    await chat.writePartial(half, "Half of a");
    await chat.fail(half, chatFailure({ reason: "model_error" }));
    expect(await chat.message(half)).toMatchObject({
      status: "failed",
      body: "Half of a",
      failure: chatFailure({ reason: "model_error" }),
    });
    // An installed iPhone app shows the body alone, so the reason is there when nothing else is.
    const none = (await chat.send("Tell me.")).answer.id;
    await chat.fail(none, chatFailure({}));
    expect(await chat.message(none)).toMatchObject({
      body: chatFailure({}),
      failure: chatFailure({}),
    });
  });

  it("says that it stopped at its length", async () => {
    const { id: userId, cookie } = await createUser();
    faux.setResponses([fauxAssistantMessage("The first of ten", { stopReason: "length" })]);
    expect(await say(userId, cookie, "Name ten.")).toMatchObject({
      status: "done",
      body: "The first of ten",
      cut: true,
    });
    faux.setResponses([fauxAssistantMessage("One.")]);
    expect((await say(userId, cookie, "Name one.")).cut).toBe(false);
  });

  it("is failed for a reader of the stream alone when its run was lost, and not while it goes on", async () => {
    const { id: userId, cookie } = await createUser();
    const chat = new Chat(env.DB, userId);
    const age = (id: string) =>
      env.DB.prepare("UPDATE chat_messages SET updated_at = ? WHERE id = ?")
        .bind(Date.now() - ANSWER_TIMEOUT_MS - 1000, id)
        .run();
    const lost = (await chat.send("Is anyone there?")).answer.id;
    await age(lost);
    const messages = messagesIn(await (await call(`/chat/${lost}/stream`, { cookie })).text());
    expect(messages.at(-1)).toMatchObject({ status: "failed", failure: expect.any(String) });

    slowModel(30).setResponses([fauxAssistantMessage("word ".repeat(40))]);
    const going = await ask(cookie, "Say something long.");
    await age(going);
    await expireAnswers(testEnv, userId);
    expect((await chat.row(going))?.status).toBe("answering");
    await settleAll(userId);
    expect((await chat.row(going))?.status).toBe("done");
  }, 30_000);
});

describe("what an answer carries", () => {
  it("is the pages its outside part names, out of what its searches returned", () => {
    const found = [
      { title: "One", url: "https://a.example/one" },
      { title: "Two", url: "https://a.example/one/two" },
      { title: null, url: "https://b.example/" },
      { title: "Bad", url: "javascript:alert(1)" },
    ];
    expect(
      withOutsideSources("AWS says so [3]. So does [2], and [3] again; [9] too.", found),
    ).toEqual({
      text: "AWS says so [1]. So does [2], and [1] again; [9] too.",
      sources: [found[2], found[1]],
    });
    expect(
      withOutsideSources(
        "See [a post](https://a.example/one/two) and https://c.example/x [4].",
        found,
      ),
    ).toEqual({
      text: "See a post [1] and https://c.example/x [4].",
      sources: [found[1]],
    });
    expect(withOutsideSources("Nothing named.", found).sources).toEqual([]);
    expect(withOutsideSources(null, found)).toEqual({ text: null, sources: [] });
  });

  it("is what its run changed, each with its own record", async () => {
    const { id: userId, cookie } = await createUser();
    const item = await saveAndProcess(
      cookie,
      "https://blog.example/q",
      article("Queues", ["A b."]),
    );
    faux.setResponses(
      replay([
        {
          tools: [
            {
              name: "archive_item",
              arguments: { itemId: item, instruction: "archive the queues article" },
            },
          ],
        },
        { text: "Archived." },
      ]),
    );
    const answer = await say(userId, cookie, "Please archive the queues article.");
    expect(answer.changes).toEqual([
      expect.objectContaining({ targetId: item, undoneAt: null, role: "librarian" }),
    ]);
    const { messages } = ChatHistory.parse(await (await call("/chat", { cookie })).json());
    expect(messages.at(-1)?.changes).toHaveLength(1);
  });
});

describe("what an answer is written from", () => {
  it("has what the library holds on the question before the model is asked", async () => {
    const { id: userId, cookie } = await createUser();
    const item = await saveAndProcess(
      cookie,
      "https://blog.example/jitter",
      article("Jitter", ["Jitter spreads retries so that a server does not fall over."]),
    );
    const requests: string[] = [];
    faux.setResponses(replay([{ text: "Spread them." }], requests));
    await say(userId, cookie, "jitter retries");
    expect(requests[0]).toMatch(
      new RegExp(`finds first[\\s\\S]*\\[item:${item}\\][\\s\\S]*spreads retries`),
    );
  });

  it("has the text around what matched and who wrote it, so that a fact needs no reading", async () => {
    const { id: userId, cookie } = await createUser();
    const filler = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} is about other things.`);
    const item = await saveAndProcess(
      cookie,
      "https://blog.example/herons",
      article("Birds of the canal", [
        "The canal begins at the mill.",
        ...filler,
        "The heron waits by the old lock.",
        "It was first counted there in 1931.",
        ...filler,
      ]),
    );
    await env.DB.prepare("UPDATE items SET author = 'Ada Reed' WHERE id = ?").bind(item).run();
    const requests: string[] = [];
    faux.setResponses(replay([{ text: "Long ago." }, { text: "No." }], requests));
    await say(userId, cookie, "heron lock");
    expect(requests[0]).toMatch(
      /Birds of the canal \(by Ada Reed[^)]*\): ….*counted there in 1931/,
    );
    expect(requests[0]).not.toContain("begins at the mill");

    // What the owner marked "do not process" is not read for it either (decision 285).
    await env.DB.prepare("UPDATE items SET do_not_process = 1 WHERE id = ?").bind(item).run();
    await say(userId, cookie, "heron lock again");
    expect(requests[1]).not.toContain("1931");
  });

  it("holds a long conversation to its room, the latest exchange whole", () => {
    const message = (n: number, author: "owner" | "librarian", body: string) =>
      ({
        id: String(n),
        author,
        author_name: null,
        body,
        outside: author === "librarian" ? "From the web." : null,
      }) as never;
    const who = (m: { author: string }, body: string) => `${m.author}: ${body}`;
    const long = Array.from({ length: 30 }, (_, n) => [
      message(2 * n, "owner", `Question ${n}?`),
      message(2 * n + 1, "librarian", `First of ${n} [item:i${n}].\n\n${"More. ".repeat(600)}`),
    ]).flat();
    const shown = history(long, who as never);
    expect(shown.length).toBeLessThanOrEqual(HISTORY_CHARACTERS);
    expect(
      shown.endsWith(
        `First of 29 [item:i29].\n\n${"More. ".repeat(600)}\nOutside the library: From the web.`,
      ),
    ).toBe(true);
    expect(shown).toContain("owner: Question 0?");
    expect(shown).toContain("First of 3 [item:i3]. […]");
    const short = long.slice(0, 2);
    expect(history(short, who as never)).toBe(
      `owner: Question 0?\n\nlibrarian: First of 0 [item:i0].\n\n${"More. ".repeat(600)}\nOutside the library: From the web.`,
    );
  });

  it("shows the newest 500 messages, oldest first", async () => {
    const { id: userId } = await createUser();
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 501)
       INSERT INTO chat_messages (id, user_id, author, body, status, created_at, updated_at)
       SELECT ?1 || i, ?1, 'owner', 'm' || i, 'done', ?2 + i, ?2 FROM n`,
    )
      .bind(userId, Date.now() - 1_000_000)
      .run();
    const { messages } = await new Chat(env.DB, userId).list();
    expect(messages).toHaveLength(500);
    expect(messages[0]?.body).toBe("m2");
    expect(messages.at(-1)?.body).toBe("m501");
  });

  it("can be a passage far into an item, and a search by day, kind, type and Topic", async () => {
    const { id: userId, cookie } = await createUser();
    const filler = Array.from(
      { length: 60 },
      (_, i) => `Paragraph ${i} speaks at length about nothing in particular, as paragraphs do.`,
    );
    const item = await saveAndProcess(
      cookie,
      "https://blog.example/long",
      article("A long piece", [...filler, "The heron eats at dawn, by the old lock.", ...filler]),
    );
    const host = {
      env: () => testEnv,
      userId: () => userId,
      notes: memoryRunNotes(),
      run: () => ({ id: "r", kind: "chat", highlightId: null }),
    } as never;
    const use = async (name: string, args: object) => {
      const tool = librarianTools(host).find((t) => t.name === name);
      const result = await tool?.execute(
        args as never,
        { conversationId: "c" } as never,
        {} as never,
      );
      const said = (result as { output: { text: string }[] }).output[0]?.text ?? "";
      return said.startsWith("{") || said.startsWith("[") ? JSON.parse(said) : said;
    };
    const start = await use("read_item", { itemId: item });
    expect(start.text).not.toContain("heron");
    expect(start).toMatchObject({
      textFrom: 0,
      textTo: 4000,
      more: true,
      savedOn: expect.stringMatching(/^\d{4}-/),
    });
    const [hit] = await use("search_library", { query: "heron", kind: "item", type: "article" });
    expect(hit).toMatchObject({ id: item, shelf: "reading", savedOn: start.savedOn });
    expect((await use("read_item", { itemId: item, near: hit.snippet })).text).toContain(
      "heron eats at dawn",
    );
    const next = await use("read_item", { itemId: item, from: start.textTo });
    expect(next.textFrom).toBe(4000);
    expect(await use("search_library", { query: "heron", type: "video" })).toEqual([]);
    expect(await use("search_library", { query: "heron", savedUntil: "2020-01-01" })).toEqual([]);
    expect(await use("search_library", { query: "heron", savedFrom: start.savedOn })).not.toEqual(
      [],
    );
    expect(await use("search_library", { query: "heron", topic: "No such Topic" })).toMatch(
      /no such Topic/,
    );
    await env.DB.prepare("UPDATE items SET do_not_process = 1 WHERE id = ?").bind(item).run();
    expect(
      JSON.stringify(await use("read_item", { itemId: item, near: "heron eats" })),
    ).not.toContain("dawn");
    expect(placeOf("a b", "nowhere")).toBeNull();
  });
});

describe("an outside assistant's question", () => {
  const stored = (userId: string) =>
    env.DB.prepare(
      "SELECT COUNT(*) AS n FROM chat_messages WHERE user_id = ? AND author = 'assistant'",
    )
      .bind(userId)
      .first<number>("n");

  it("that outlasts the wait comes back as a handle to its answer, and asked again is the same", async () => {
    const { id } = await createUser();
    agentHost.askWaitMs = 50;
    slowModel(40).setResponses([
      fauxAssistantMessage(`${"word ".repeat(30)}end.`),
      fauxAssistantMessage("Another."),
    ]);
    const first = await service().ask(caller(id), { question: "What is new?" });
    expect(first).toMatchObject({ pending: true, questionId: expect.any(String), answer: "" });
    const { questionId } = first as { questionId: string };
    expect(await service().ask(caller(id), { question: "What is new?" })).toMatchObject({
      pending: true,
      questionId,
    });
    expect(await stored(id)).toBe(1);
    // Another question waits its turn, whoever asks it, and nobody else is given the answer.
    expect(
      await service().ask(caller(id, "client-2"), { question: "And what else?" }),
    ).toMatchObject({
      error: expect.stringMatching(/another assistant's question/),
    });
    expect(await service().ask(caller(id, "client-2"), { questionId })).toMatchObject({
      error: expect.stringMatching(/no question with that questionId/),
    });
    expect(await stored(id)).toBe(1);
    agentHost.askWaitMs = 20_000;
    const whole = await service().ask(caller(id), { questionId });
    expect(whole).toMatchObject({ answer: expect.stringMatching(/end\.$/), citations: [] });
    expect(whole).not.toHaveProperty("pending");
  }, 30_000);

  it("whose run failed is an error", async () => {
    const { id } = await createUser();
    faux.setResponses(
      Array.from({ length: 8 }, () =>
        fauxAssistantMessage("", { stopReason: "error", errorMessage: "invalid request" }),
      ),
    );
    expect(await service().ask(caller(id), { question: "What is new?" })).toEqual({
      error: chatFailure({ reason: "model_error" }).replace(/\.$/, ""),
    });
  });

  it("is refused past the day's number, in the browser too, and the owner's own is not", async () => {
    const { id, cookie } = await createUser();
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?3)
       INSERT INTO chat_messages (id, user_id, author, author_name, body, status, created_at, updated_at)
       SELECT ?1 || i, ?1, 'assistant', 'Claude', 'q', 'done', ?2, ?2 FROM n`,
    )
      .bind(id, Date.now(), ASSISTANT_QUESTIONS_A_DAY)
      .run();
    const refused = await service().ask(caller(id), { question: "One more?" });
    expect(refused).toMatchObject({ error: expect.stringMatching(/enough questions/) });
    expect(JSON.stringify(refused)).not.toMatch(/\d/);
    const browser = await call("/webmcp/ask", {
      method: "POST",
      cookie,
      body: JSON.stringify({ question: "One more?" }),
    });
    expect(browser.status).toBe(429);
    expect(await stored(id)).toBe(ASSISTANT_QUESTIONS_A_DAY);
    expect(await librarian(id).runs()).toHaveLength(0);
    faux.setResponses([fauxAssistantMessage("Of course.")]);
    expect((await say(id, cookie, "One more?")).body).toBe("Of course.");
  });

  it("put twice at once by two assistants starts one run", async () => {
    const { id } = await createUser();
    slowModel(200).setResponses([
      fauxAssistantMessage("word ".repeat(40)),
      fauxAssistantMessage("B."),
    ]);
    const answers = await Promise.all([
      service().ask(caller(id, "client-1"), { question: "First?" }),
      service().ask(caller(id, "client-2"), { question: "Second?" }),
    ]);
    expect(answers.filter((a) => "error" in a)).toHaveLength(1);
    expect(await librarian(id).runs()).toHaveLength(1);
  }, 30_000);
});

describe("an outside assistant's comment", () => {
  it("is refused past the day's number, and leaves nothing behind", async () => {
    const { id, cookie } = await createUser();
    const item = await saveAndProcess(cookie, "https://blog.example/c", article("C", ["A b c."]));
    const page = await new EncyclopediaActions(env.DB, id).createPage({
      kind: "concept",
      title: "Commented",
      summary: "A page.",
      body: `A sentence [item:${item}].`,
      reason: "test",
    });
    if ("error" in page) throw new Error(page.error);
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?4)
       INSERT INTO page_comments (id, user_id, page_id, kind, body, author, state, created_at, updated_at)
       SELECT ?1 || 'c' || i, ?1, ?2, 'question', 'q', 'assistant', 'answered', ?3, ?3 FROM n`,
    )
      .bind(id, page.pageId, Date.now(), ASSISTANT_COMMENTS_A_DAY)
      .run();
    const rows = async () =>
      JSON.stringify(
        await Promise.all(
          ["page_comments", "page_comment_messages", "activities", "changes"].map((table) =>
            env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`)
              .bind(id)
              .first("n"),
          ),
        ),
      );
    const before = await rows();
    const runs = (await librarian(id).runs()).length;
    expect(
      await service().commentOnPage(caller(id), {
        pageId: page.pageId,
        kind: "question",
        body: "Why?",
      }),
    ).toMatchObject({ error: expect.stringMatching(/enough comments/) });
    const browser = await call(`/webmcp/pages/${page.pageId}/comments`, {
      method: "POST",
      cookie,
      body: JSON.stringify({ kind: "question", body: "Why?" }),
    });
    expect(browser.status).toBe(429);
    expect(await rows()).toBe(before);
    expect((await librarian(id).runs()).length).toBe(runs);
    const own = await call(`/pages/${page.pageId}/comments`, {
      method: "POST",
      cookie,
      body: JSON.stringify({ kind: "question", body: "Why?" }),
    });
    expect(own.status).toBe(201);
    // A library in a store of its own refuses it in the same words.
    await moveToStore(id);
    expect(
      await service().commentOnPage(caller(id), {
        pageId: page.pageId,
        kind: "question",
        body: "Why?",
      }),
    ).toMatchObject({ error: expect.stringMatching(/enough comments/) });
    const there = await call(`/webmcp/pages/${page.pageId}/comments`, {
      method: "POST",
      cookie,
      body: JSON.stringify({ kind: "question", body: "Why?" }),
    });
    expect(there.status).toBe(429);
  });
});
