/**
 * The Librarian and the Publicist stay inside their owner's library (milestone 19, issue #55).
 * Every tool they have is called for Bob with each of Alice's ids in every argument, built from
 * the tool's own argument schema, so a tool added later is tried without a line here. Then every
 * kind of run is started for Bob, and nothing his model is shown holds Alice's canary.
 */
import { env } from "cloudflare:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { beforeAll, describe, expect, it } from "vitest";
import { cardTools } from "../src/agent/cards";
import { encyclopediaTools } from "../src/agent/encyclopedia";
import { groundingTools, publicistTools } from "../src/agent/publicist";
import { memoryRunNotes } from "../src/agent/run-notes";
import { type AgentTask, agentRuntime } from "../src/agent/runtime";
import { librarianTools, type ToolHost } from "../src/agent/tools";
import { newId } from "../src/util";
import { faux, seen } from "./agent";
import { call, createUser, queued, resetModels, settleBackground, testEnv } from "./helpers";
import { article, highlightPassage, saveAndProcess } from "./intelligence";
import { CANARY, everythingOf, type Library, seed } from "./isolation-seed";

/** Words of Alice's article, which a search of her library would find. */
const HER_WORDS = "private article keeping things paragraph";

interface Schema {
  type?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  enum?: unknown[];
  const?: unknown;
  anyOf?: Schema[];
  minimum?: number;
}

/** A value for one argument: `id` wherever text can name a thing, `pick` choosing among options. */
function valueFor(schema: Schema, name: string, id: string, pick: number): unknown {
  if (schema.const !== undefined) return schema.const;
  if (schema.enum?.length) return schema.enum[pick % schema.enum.length];
  if (schema.anyOf?.length)
    return valueFor(schema.anyOf[pick % schema.anyOf.length] as Schema, name, id, pick);
  switch (schema.type) {
    case "object":
      return Object.fromEntries(
        Object.entries(schema.properties ?? {}).map(([key, value]) => [
          key,
          valueFor(value, key, id, pick),
        ]),
      );
    case "array":
      return [valueFor(schema.items ?? {}, name, id, pick)];
    case "integer":
    case "number":
      return schema.minimum ?? 1;
    case "boolean":
      return true;
    default:
      return /query|question|words/i.test(name) ? HER_WORDS : id;
  }
}

/** How many options the widest choice among a tool's arguments has. */
function choices(schema: Schema): number {
  const own = schema.enum?.length ?? schema.anyOf?.length ?? 1;
  const inner = [
    ...Object.values(schema.properties ?? {}),
    ...(schema.items ? [schema.items] : []),
    ...(schema.anyOf ?? []),
  ].map(choices);
  return Math.max(own, ...inner);
}

describe("the Librarian stays inside its owner's library", () => {
  let alice: { id: string; cookie: string };
  let bob: { id: string; cookie: string };
  let library: Library;

  beforeAll(async () => {
    resetModels();
    alice = await createUser("Alice");
    bob = await createUser("Bob");
    library = await seed(alice);
  });

  it("no tool reaches Alice's library, whatever id it is given", async () => {
    const before = await everythingOf(alice.id);
    const problems: string[] = [];
    const kinds = ["chat", "review", "upkeep", "compile", "comment", "pitches", "grounding"];
    let calls = 0;
    for (const kind of kinds) {
      const host = {
        env: () => testEnv,
        userId: () => bob.id,
        notes: memoryRunNotes(),
        run: () => ({
          id: `run-${kind}`,
          kind,
          highlightId: library.highlight,
          commentId: library.comment,
          chatMessageId: library.chat,
          pitchId: library.pitch,
        }),
      } as unknown as ToolHost;
      const tools = [
        ...librarianTools(host),
        ...encyclopediaTools(host),
        ...cardTools(host),
        ...publicistTools(host as never),
        ...groundingTools(host as never),
      ];
      expect(tools.length).toBeGreaterThan(30);
      for (const tool of tools) {
        const schema = tool.parameters as Schema;
        for (const id of Object.values(library)) {
          for (let pick = 0; pick < choices(schema); pick++) {
            const args = valueFor(schema, "", id, pick);
            calls++;
            let text: string;
            try {
              const result = (await tool.execute(
                args as never,
                { conversationId: "c" } as never,
                {} as never,
              )) as { output?: { text?: string }[] };
              text = JSON.stringify(result);
            } catch (error) {
              text = String(error);
            }
            if (text.includes(CANARY))
              problems.push(
                `${tool.name} (${kind}) with ${JSON.stringify(args)}: ${text.slice(0, 300)}`,
              );
          }
        }
      }
    }
    await settleBackground();
    queued.length = 0;
    expect(calls).toBeGreaterThan(1000);
    expect(problems).toEqual([]);
    expect(await everythingOf(alice.id), "nothing of Alice's changed").toEqual(before);
    for (const [table, rows] of Object.entries(await everythingOf(bob.id)))
      expect(rows.includes(CANARY), `Bob's ${table} holds the canary`).toBe(false);
  }, 120_000);

  it("no run of Bob's is shown anything of Alice's", async () => {
    const before = await everythingOf(alice.id);
    // Bob has a library of his own, so every kind of run has something to read.
    const at = Date.now();
    const own = { user_id: bob.id, created_at: at, updated_at: at };
    const item = await saveAndProcess(
      bob.cookie,
      "https://example.com/bobs-ponds",
      article("Keeping things in ponds", [
        "A private article of Bob's about keeping things, with a paragraph on ponds in winter.",
        "Ice forms first at the edges, where the water is shallow and still.",
      ]),
    );
    const highlight = await highlightPassage(bob.cookie, item, "Ice forms first at the edges");
    const mine = { source: newId(), page: newId(), comment: newId(), pitch: newId() };
    const insert = (table: string, row: Record<string, unknown>) =>
      env.DB.prepare(
        `INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row)
          .map(() => "?")
          .join(", ")})`,
      )
        .bind(...Object.values(row))
        .run();
    await insert("sources", {
      id: mine.source,
      kind: "rss",
      address: "https://example.com/bob.xml",
      title: "Bob's feed",
      status: "ok",
      next_check_at: at + 86_400_000,
      ...own,
    });
    await insert("entries", {
      id: newId(),
      source_id: mine.source,
      key: "bob-1",
      url: "https://example.com/bob/entry",
      title: "Keeping things: a paragraph on ponds",
      sort_at: at,
      expires_at: at + 86_400_000,
      ...own,
    });
    await insert("pages", {
      id: mine.page,
      kind: "concept",
      title: "Ponds",
      summary: "Bob's page on ponds",
      body: `Ice forms at the edges [item:${item}]`,
      revision: 1,
      ...own,
    });
    await insert("page_comments", {
      id: mine.comment,
      page_id: mine.page,
      kind: "question",
      body: "Is this about keeping things private?",
      author: "owner",
      state: "open",
      ...own,
    });
    await insert("pitches", {
      id: mine.pitch,
      run_id: newId(),
      angle: "Ponds in winter",
      why_now: "Bob saved it",
      format: "article",
      topic: "Ponds",
      claims: "[]",
      support: "[]",
      state: "checking",
      checks: "{}",
      ...own,
    });

    // The model stand-in looks around with every reading tool, then ends the run.
    const requests: string[] = [];
    const turn = (context: Parameters<typeof seen>[0]) => {
      requests.push(seen(context));
      const roles = context.messages.map((m) => (m as { role?: string }).role);
      const looked = roles.at(-1) !== "user";
      return looked
        ? fauxAssistantMessage("Done.")
        : fauxAssistantMessage(
            [
              fauxToolCall("search_library", { query: HER_WORDS } as never),
              fauxToolCall("read_item", { itemId: library.item } as never),
              fauxToolCall("read_page", { pageId: library.page } as never),
            ],
            { stopReason: "toolUse" },
          );
    };
    faux.setResponses(Array.from({ length: 200 }, () => turn));

    const runtime = agentRuntime(testEnv);
    const stub = env.LIBRARIAN.get(env.LIBRARIAN.idFromName(bob.id));
    const tasks: AgentTask[] = [
      { kind: "review" },
      { kind: "periodicals" },
      { kind: "discover" },
      { kind: "references", highlightId: highlight.highlight.id },
      { kind: "references", highlightId: library.highlight },
      { kind: "pitches" },
      { kind: "grounding", pitchId: mine.pitch },
      { kind: "grounding", pitchId: library.pitch },
      { kind: "compile" },
      { kind: "upkeep" },
      { kind: "comment", commentId: mine.comment },
      { kind: "comment", commentId: library.comment },
      { kind: "chat", answerId: library.chat },
    ];
    const outcomes: string[] = [];
    for (const [index, task] of tasks.entries()) {
      const shown = requests.length;
      let status: string;
      try {
        status = (await runtime.run(bob.id, task, `isolation-${index}`)).status;
        for (const run of await stub.runs()) await stub.settle(run.id);
      } catch (error) {
        status = `refused: ${String(error).slice(0, 80)}`;
      }
      outcomes.push(`${task.kind}${index}: ${status}, ${requests.length - shown} requests`);
    }
    // Chat, as Bob would ask it.
    await call("/chat", {
      method: "POST",
      cookie: bob.cookie,
      body: JSON.stringify({ body: `What do I hold about ${HER_WORDS}?` }),
    });
    await settleBackground();
    for (const run of await stub.runs()) await stub.settle(run.id);
    queued.length = 0;

    // A task that names a thing of Alice's finds nothing to do.
    for (const [index, task] of tasks.entries()) {
      const named = Object.values(task).some((value) => Object.values(library).includes(value));
      if (named) expect(outcomes[index], task.kind).toMatch(/: (skipped|refused)/);
    }
    // Seven kinds of run and the Chat answer each showed the model a prompt, then what its tools found.
    expect(outcomes.filter((outcome) => outcome.includes("submitted, 2 requests"))).toHaveLength(7);
    expect(requests.length, "the runs showed the model something").toBeGreaterThanOrEqual(16);
    expect(requests.join("\n")).toContain("Bob");
    expect(requests.filter((text) => text.includes(CANARY))).toEqual([]);
    expect(await everythingOf(alice.id), "nothing of Alice's changed").toEqual(before);
    for (const [table, rows] of Object.entries(await everythingOf(bob.id)))
      expect(rows.includes(CANARY), `Bob's ${table} holds the canary`).toBe(false);
  }, 120_000);
});
