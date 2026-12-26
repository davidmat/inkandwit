/**
 * The Librarian and the Publicist work on a library in its member's store (decision 998, #557):
 * every tool they have is called for a member whose library has moved, with the member's own ids,
 * and every kind of run is started for them. Nothing may ask the store for a table of the
 * register's, which a store refuses.
 */
import { env, runInDurableObject } from "cloudflare:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { cardTools } from "../src/agent/cards";
import { encyclopediaTools } from "../src/agent/encyclopedia";
import { agentHost } from "../src/agent/host";
import { groundingTools, publicistTools } from "../src/agent/publicist";
import { memoryRunNotes } from "../src/agent/run-notes";
import { type AgentTask, agentRuntime, librarianOf } from "../src/agent/runtime";
import { librarianTools, type ToolHost } from "../src/agent/tools";
import { registerOf } from "../src/store/database";
import { tablesOf } from "../src/store/places";
import { libraryOf, memberEnv } from "../src/store/remote";
import { faux, seen } from "./agent";
import { call, createUser, queued, resetModels, settleBackground, testEnv } from "./helpers";
import { type Library, seed } from "./isolation-seed";
import { moveToStore } from "./store-copy";
import { choices, HER_WORDS, type Schema, valueFor } from "./tool-arguments";

/** What a store says of a table that is not a library's, and what SQLite says of a broken statement. */
const REFUSED = /not in a member's store|D1_ERROR|SQLITE_|no such (table|column)/;

const ONLY_THERE = "A title only the store has";

describe("the Librarian, for a member whose library is in their store", () => {
  let alice: { id: string; cookie: string };
  let library: Library;

  beforeAll(async () => {
    resetModels();
    alice = await createUser("Alice in a store");
    library = await seed(alice);
    await moveToStore(alice.id);
    // The copy in the database stays (`moveToStore`), so a title only the store has tells which
    // of the two was read.
    await libraryOf(env, alice.id, "own")
      .prepare("UPDATE items SET title = ? WHERE user_id = ? AND id = ?")
      .bind(ONLY_THERE, alice.id, library.item)
      .run();
  });

  /** How many rows each of the library's tables holds for Alice, in the database and in her store. */
  async function libraryRows() {
    const count = async (db: D1Database) => {
      const counts: Record<string, number> = {};
      for (const table of tablesOf("store")) {
        const row = await db
          .prepare(`SELECT COUNT(*) AS n, MAX(rowid) AS last FROM ${table} WHERE user_id = ?`)
          .bind(alice.id)
          .first<{ n: number; last: number | null }>();
        counts[table] = (row?.n ?? 0) * 1e9 + (row?.last ?? 0);
      }
      return counts;
    };
    return { here: await count(env.DB), there: await count(libraryOf(env, alice.id, "own")) };
  }

  it("every tool works there", async () => {
    const before = await libraryRows();
    const own = await memberEnv(testEnv, alice.id);
    expect(own).not.toBe(testEnv);
    const problems: string[] = [];
    let calls = 0;
    let read = "";
    for (const kind of ["chat", "review", "upkeep", "compile", "comment", "pitches", "grounding"]) {
      const host = {
        env: () => own,
        userId: () => alice.id,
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
      for (const tool of tools) {
        const schema = tool.parameters as Schema;
        for (const id of Object.values(library)) {
          for (let pick = 0; pick < choices(schema); pick++) {
            const args = valueFor(schema, "", id, pick);
            calls++;
            let text: string;
            try {
              text = JSON.stringify(
                await tool.execute(args as never, { conversationId: "c" } as never, {} as never),
              );
            } catch (error) {
              text = String(error);
            }
            if (tool.name === "read_item" && id === library.item) read = text;
            if (REFUSED.test(text)) problems.push(`${tool.name} (${kind}): ${text.slice(0, 200)}`);
          }
        }
      }
    }
    await settleBackground();
    queued.length = 0;
    expect(calls).toBeGreaterThan(1000);
    expect([...new Set(problems)]).toEqual([]);
    expect(read).toContain(ONLY_THERE);
    // The tools changed the library, and none of it in the copy the database still has.
    const after = await libraryRows();
    expect(after.there).not.toEqual(before.there);
    expect(after.here).toEqual(before.here);
  }, 240_000);

  it("every kind of run works there, in the member's own Librarian", async () => {
    const before = await libraryRows();
    const requests: string[] = [];
    const turn = (context: Parameters<typeof seen>[0]) => {
      requests.push(seen(context));
      const roles = context.messages.map((m) => (m as { role?: string }).role);
      return roles.at(-1) !== "user"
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
    const stub = librarianOf(env, alice.id, "own");
    const tasks: AgentTask[] = [
      { kind: "review", always: true },
      { kind: "periodicals" },
      { kind: "discover" },
      { kind: "references", highlightId: library.highlight },
      { kind: "pitches" },
      { kind: "grounding", pitchId: library.pitch },
      { kind: "compile" },
      { kind: "upkeep" },
      { kind: "comment", commentId: library.comment },
      { kind: "chat", answerId: library.chat },
    ];
    const outcomes: string[] = [];
    for (const [index, task] of tasks.entries()) {
      const shown = requests.length;
      let status: string;
      try {
        const receipt = await runtime.run(alice.id, task, `in-store-${index}`);
        status = `${receipt.status}${receipt.reason ? ` (${receipt.reason})` : ""}`;
        for (const run of await stub.runs()) {
          const settled = await stub.settle(run.id);
          if (settled.status !== "done") status += `, ${settled.status} ${settled.reason}`;
        }
      } catch (error) {
        status = `threw: ${String(error).slice(0, 200)}`;
      }
      outcomes.push(`${task.kind}: ${status}, ${requests.length - shown} requests`);
    }
    await settleBackground();
    queued.length = 0;
    expect(
      outcomes.filter((outcome) => REFUSED.test(outcome) || /threw|failed/.test(outcome)),
    ).toEqual([]);
    // Five kinds have something to do in this library, and each showed the model a prompt, then
    // what its tools found.
    expect(outcomes.filter((outcome) => /: submitted, 2 requests/.test(outcome))).toHaveLength(5);
    // Each run was scored, and its score kept with the ledger, in the register.
    const scored = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM run_scores WHERE user_id = ? AND status = 'done'",
    )
      .bind(alice.id)
      .first<number>("n");
    expect(scored).toBe(5);
    // What the model was shown is the store's.
    expect(requests.join("\n")).toContain(ONLY_THERE);
    expect((await libraryRows()).here).toEqual(before.here);
  }, 240_000);

  it("answers Chat there, from the route to the answer", async () => {
    const before = await libraryRows();
    faux.setResponses([fauxAssistantMessage("You hold one page about keeping things.")]);
    const sent = await call("/chat", {
      method: "POST",
      cookie: alice.cookie,
      body: JSON.stringify({ body: "What do I hold?" }),
    });
    expect(sent.status).toBe(202);
    const { answer } = (await sent.json()) as { answer: { id: string } };
    const stub = librarianOf(env, alice.id, "own");
    for (const run of await stub.runs()) await stub.settle(run.id);
    await settleBackground();
    const chat = (await (await call("/chat", { cookie: alice.cookie })).json()) as {
      messages: { id: string; body: string; status: string }[];
    };
    expect(chat.messages.find((message) => message.id === answer.id)).toMatchObject({
      body: "You hold one page about keeping things.",
      status: "done",
    });
    // As it was written: the stream ends with the answer.
    const stream = await call(`/chat/${answer.id}/stream`, { cookie: alice.cookie });
    expect(await stream.text()).toContain("You hold one page about keeping things.");
    expect((await libraryRows()).here).toEqual(before.here);
  }, 60_000);

  it("writes a draft there when the member asks for one", async () => {
    const before = await libraryRows();
    // The seeded pitch has its draft: without it, the Publicist is asked.
    await libraryOf(env, alice.id, "own")
      .prepare("DELETE FROM drafts WHERE user_id = ? AND id = ?")
      .bind(alice.id, library.draft)
      .run();
    faux.setResponses([
      fauxAssistantMessage(
        [
          fauxToolCall("write_draft", {
            title: "Keeping things",
            body: `Things are kept in paragraphs [item:${library.item}].`,
          } as never),
        ],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("Written."),
    ]);
    const asked = await call(`/pitches/${library.pitch}/draft`, {
      method: "POST",
      cookie: alice.cookie,
    });
    expect(`${asked.status} ${await asked.text()}`).toMatch(/^201 .*Keeping things/);
    expect((await libraryRows()).here).toEqual(before.here);
  }, 60_000);

  it("does no work while the register has not said where the library is", async () => {
    // The register is away when the object asks: a guess would send its work to the database,
    // where a library in a store has nothing, or an old copy.
    let away = true;
    agentHost.env = Object.defineProperty(
      Object.create(null, Object.getOwnPropertyDescriptors(agentHost.env)),
      "DB",
      {
        enumerable: true,
        configurable: true,
        value: new Proxy(env.DB, {
          get(db, name) {
            if (name === "prepare")
              return (sql: string) => {
                if (away && sql.includes("SELECT store FROM users"))
                  throw new Error("the register is away");
                return db.prepare(sql);
              };
            const value = Reflect.get(db, name);
            return typeof value === "function" ? value.bind(db) : value;
          },
        }),
      },
    );
    onTestFinished(() => {
      delete agentHost.env?.DB;
    });
    await runInDurableObject(librarianOf(env, alice.id, "own"), async (instance) => {
      const librarian = instance as unknown as {
        own: boolean | undefined;
        place(userId: string): Promise<void>;
        placed(): Promise<void>;
        hostEnv(): Env;
      };
      // A run under way keeps the place it was started with while another question fails.
      expect(librarian.own).toBe(true);
      await expect(librarian.place(alice.id)).rejects.toThrow("the register is away");
      expect(librarian.own).toBe(true);
      // An object that has just woken has not heard yet.
      librarian.own = undefined;
      await expect(librarian.place(alice.id)).rejects.toThrow("the register is away");
      expect(librarian.own).toBeUndefined();
      expect(() => librarian.hostEnv()).toThrow("not told where the library is");
      await expect(librarian.placed()).rejects.toThrow("the register is away");
      // Once the register answers, what asks next learns the place, and it is the store.
      away = false;
      await librarian.placed();
      const db = librarian.hostEnv().DB;
      expect(registerOf(db)).not.toBe(db);
    });
  });
});
