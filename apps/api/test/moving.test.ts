import { env } from "cloudflare:test";
import { JOB_NAMES } from "@library/schema";
import { CONTRACT } from "@library/schema/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type AgentTask, agentRuntime } from "../src/agent/runtime";
import { AssistantActions } from "../src/assistant";
import { ACTIONS_THAT_CHANGE, AssistantService } from "../src/assistant-service";
import { forgetSessions } from "../src/auth";
import { runJob } from "../src/jobs";
import { Library } from "../src/library";
import type { PipelineMessage } from "../src/pipeline";
import { placeOf } from "../src/store/door";
import { useStoreBindings } from "../src/store/member-store";
import { changesLibrary, closed, LibraryMoving, MOVING } from "../src/store/moving";
import { PLACE, tablesOf } from "../src/store/places";
import { libraryOf, memberEnv } from "../src/store/remote";
import { faux } from "./agent";
import { QUERIES as ASKED, BODIES } from "./bodies";
import { call, createUser, passkeyChecked, queued, settleBackground, testEnv } from "./helpers";
import { CANARY, type Library as Seeded, seed } from "./isolation-seed";
import { QUERIES } from "./load/measure";
import { pathFor } from "./owned";
import { statements } from "./statements";

/**
 * A library on its way into its member's own store (#560, decision 1157). While the account's
 * `store` is `moving` its rows are copied, so nothing may change them, through any door: these
 * tests write through each one and then look for a row that differs, in the database and in the
 * store.
 */

const ROUTES = CONTRACT.filter((o) => o.auth !== false).map((o) => ({
  o,
  name: `${o.method.toUpperCase()} ${o.path}`,
  place: placeOf(o.method.toUpperCase(), o.path.replace(/\{(\w+)\}/g, "x")),
}));

/** Every row of a member's library in the database, a table at a time. */
async function kept(member: string, db: D1Database = env.DB): Promise<Record<string, string[]>> {
  const rows: Record<string, string[]> = {};
  for (const table of tablesOf("store")) {
    const { results } = await db
      .prepare(`SELECT * FROM ${table} WHERE user_id = ?`)
      .bind(member)
      .all<Record<string, unknown>>();
    rows[table] = results.map((row) => JSON.stringify(row)).sort();
  }
  return rows;
}

async function flag(member: string, to: "shared" | "moving" | "own"): Promise<void> {
  await env.DB.prepare("UPDATE users SET store = ? WHERE id = ?").bind(to, member).run();
  forgetSessions();
}

describe.skipIf(Boolean(env.STORE))("a library that is being moved", () => {
  let alice: Awaited<ReturnType<typeof createUser>>;
  let library: Seeded;
  let before: Record<string, string[]>;
  const statuses = new Map<string, number>();
  const address = (route: (typeof ROUTES)[number]) =>
    `${pathFor(route.o, library)}${QUERIES[route.o.path] ?? ASKED[route.o.id]?.(library) ?? ""}`;
  const reads = ROUTES.filter((route) => route.o.method === "get" && route.place === "store");

  beforeAll(async () => {
    useStoreBindings(() => ({ AI: testEnv.AI, VECTORS: testEnv.VECTORS, INGEST: testEnv.INGEST }));
    alice = await createUser("Alice, on her way");
    library = await seed(alice);
    await settleBackground();
    queued.length = 0;
    // What each read answers while the library is where it was, and what it may leave behind.
    for (const read of reads)
      statuses.set(read.name, (await call(address(read), { cookie: alice.cookie })).status);
    await settleBackground();
    before = await kept(alice.id);
    await flag(alice.id, "moving");
    // A move holds it, and a step is at work on it: without one the schedule would give the
    // library back to the database (`sendMoves`).
    await env.DB.prepare(
      `INSERT INTO store_moves (user_id, state, lease_until, asked_at, touched_at)
       VALUES (?, 'copying', ?, ?, ?)`,
    )
      .bind(alice.id, Date.now() + 3600_000, Date.now(), Date.now() + 3600_000)
      .run();
  }, 120_000);
  afterAll(async () => {
    useStoreBindings(null);
    await env.DB.prepare("DELETE FROM store_moves WHERE user_id = ?").bind(alice.id).run();
    await flag(alice.id, "shared");
  });

  /** Nothing of the library differs, and nothing was written into the store. */
  const untouched = async () => {
    await settleBackground();
    const now = await kept(alice.id);
    const differs = Object.keys(now).filter(
      (table) => JSON.stringify(now[table]) !== JSON.stringify(before[table]),
    );
    expect(differs).toEqual([]);
    const there = await kept(alice.id, libraryOf(env, alice.id, "own"));
    expect(Object.entries(there).filter(([, rows]) => rows.length > 0)).toEqual([]);
  };

  it("holds enough to tell", () => {
    expect(Object.values(before).flat().length).toBeGreaterThan(20);
    expect(JSON.stringify(before)).toContain(CANARY);
  });

  it("answers every change of the library with a moment's wait, and makes none", async () => {
    const changes = ROUTES.filter((route) => route.o.method !== "get" && route.place === "store");
    expect(changes.length).toBeGreaterThan(40);
    const wrong: string[] = [];
    for (const change of changes) {
      const sent = BODIES[change.o.id]?.(library)?.body;
      const response = await call(address(change), {
        method: change.o.method.toUpperCase(),
        cookie: alice.cookie,
        ...(sent === undefined ? {} : { body: JSON.stringify(sent) }),
      });
      const said = await response.text();
      if (response.status !== 503 || !said.includes(MOVING) || !response.headers.get("Retry-After"))
        wrong.push(`${change.name}: ${response.status} ${said.slice(0, 80)}`);
    }
    expect(wrong).toEqual([]);
    expect(queued).toEqual([]);
    await untouched();
  });

  it("still changes the account itself, which is no part of the library", async () => {
    await passkeyChecked(alice.id);
    const options = await call("/membership/passkeys/options", {
      method: "POST",
      cookie: alice.cookie,
    });
    expect(options.status).toBe(200);
    const address = await call("/membership/email", {
      method: "POST",
      cookie: alice.cookie,
      body: JSON.stringify({ email: `on-her-way-${alice.id}@example.com` }),
    });
    expect(address.status).toBe(202);
    await untouched();
  });

  it("still answers every read, from where the library is", async () => {
    const wrong: string[] = [];
    for (const read of reads) {
      const response = await call(address(read), { cookie: alice.cookie });
      if (response.status !== statuses.get(read.name))
        wrong.push(`${read.name}: ${response.status}, was ${statuses.get(read.name)}`);
      await response.arrayBuffer();
    }
    expect(wrong).toEqual([]);
    expect([...statuses.values()].filter((status) => status === 200).length).toBeGreaterThan(40);
    await untouched();
  });

  it("answers the two reads that also tidy, the first time they are asked", async () => {
    // Nothing was read before it closed: a Topic has no page yet, and no entry's page was kept.
    const bea = await createUser("Bea, on her way");
    const hers = await seed(bea);
    await settleBackground();
    queued.length = 0;
    await env.DB.batch([
      env.DB.prepare("DELETE FROM entry_contents WHERE user_id = ?").bind(bea.id),
      env.DB.prepare(
        "INSERT INTO topics (id, user_id, name, created_at, updated_at) VALUES (?, ?, 'No page yet', 1, 1)",
      ).bind(crypto.randomUUID(), bea.id),
    ]);
    const then = await kept(bea.id);
    const paths = ["/encyclopedia", `/entries/${hers.entry}/content?origin=page`];
    await flag(bea.id, "moving");
    try {
      for (const path of paths) {
        const answer = await call(path, { cookie: bea.cookie });
        expect(answer.status, path).toBe(200);
        await answer.arrayBuffer();
      }
      await settleBackground();
      expect(await kept(bea.id)).toEqual(then);
    } finally {
      await flag(bea.id, "shared");
    }
    // Once it is open again the same reads do their tidying.
    for (const path of paths) await (await call(path, { cookie: bea.cookie })).arrayBuffer();
    await settleBackground();
    const now = await kept(bea.id);
    expect(now.entry_contents?.length).toBe(1);
    expect(now.pages?.length).toBeGreaterThan(then.pages?.length ?? 0);
  });

  it("answers an assistant's change the same, and begins nothing", async () => {
    const service = new AssistantService(
      { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext,
      testEnv,
    );
    const c = { userId: alice.id, clientId: "https://claude.ai/client", clientName: "Claude" };
    const a = library;
    const changes: Record<string, () => Promise<unknown>> = {
      save: () => service.save(c, { url: "https://example.com/while-moving" }),
      tag: () => service.tag(c, { itemId: a.item, tags: ["assistant"] }),
      highlight: () => service.highlight(c, { itemId: a.item, quote: "Paragraph 1" }),
      annotate: () => service.annotate(c, { target: "item", id: a.item, note: "A note" }),
      addToCollection: () => service.addToCollection(c, { itemId: a.item, collection: "New" }),
      commentOnPage: () =>
        service.commentOnPage(c, { pageId: a.page, kind: "question", body: "Why?" }),
      acceptAcquisition: () => service.acceptAcquisition(c, { acquisitionId: a.acquisition }),
      saveEntry: () => service.saveEntry(c, { entryId: a.entry }),
      subscribe: () =>
        service.subscribe(c, {
          kind: "feed",
          settings: { address: "https://fieldnotes.example.org/feed/" },
        }),
      ask: () => service.ask(c, { question: "What is new?" }),
    };
    // Every method of an assistant's actions is one of these changes, or one of its own helpers,
    // which change nothing by themselves: a new one is put on either list by choice.
    const helpers = ["carriesMore", "itemOrigin", "log", "reasonOf"];
    const methods = Object.getOwnPropertyNames(AssistantActions.prototype).filter(
      (name) => name !== "constructor",
    );
    expect(methods.sort()).toEqual([...ACTIONS_THAT_CHANGE, ...helpers].sort());
    expect(Object.keys(changes).sort()).toEqual([...ACTIONS_THAT_CHANGE, "ask"].sort());
    const wrong: string[] = [];
    for (const [name, change] of Object.entries(changes)) {
      const answer = JSON.stringify(await change());
      if (!answer.includes(MOVING)) wrong.push(`${name}: ${answer.slice(0, 120)}`);
    }
    expect(wrong).toEqual([]);
    // What it reads, it still reads.
    expect(JSON.stringify(await service.readItem(alice.id, { itemId: a.item }))).toContain(CANARY);
    expect(queued).toEqual([]);
    await untouched();
  });

  it("puts every stage of the queue off without a try, and runs none", async () => {
    const userId = alice.id;
    const a = library;
    // The mover's own message is the one that works meanwhile (`mover.test.ts`).
    const messages: { [Stage in Exclude<PipelineMessage["stage"], "move">]: PipelineMessage } = {
      snapshot: { stage: "snapshot", userId, itemId: a.item },
      extract: { stage: "extract", userId, itemId: a.item },
      transcribe: { stage: "transcribe", userId, itemId: a.item },
      enrich: { stage: "enrich", userId, itemId: a.item },
      visual: { stage: "visual", userId, itemId: a.item, requested: true },
      media: {
        stage: "media",
        userId,
        itemId: a.item,
        src: "https://media.example/a.mp3",
        requested: true,
      },
      picture: { stage: "picture", userId, itemId: a.item, picture: "a".repeat(64) },
      connect: { stage: "connect", userId, itemId: a.item, highlightId: a.highlight },
      index: { stage: "index", userId, noteId: a.note },
      ground: { stage: "ground", userId, pitchId: a.pitch, check: 1 },
      check: { stage: "check", userId, sourceId: a.source },
      reembed: { stage: "reembed", userId, model: "test" },
    };
    for (const [stage, message] of Object.entries(messages)) {
      queued.length = 0;
      queued.push(message);
      // On its last try: a stage that ran and failed would go to the dead letters.
      const [outcome] = await drainOnce(5);
      expect(outcome, stage).toBe("ack");
      // The same message waits in the queue again.
      expect(queued, stage).toEqual([message]);
    }
    queued.length = 0;
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM dead_letters WHERE user_id = ?")
        .bind(userId)
        .first("n"),
    ).toBe(0);
    await untouched();
  });

  it("starts no run of the Librarian or the Publicist", async () => {
    const runtime = agentRuntime(testEnv);
    const tasks: AgentTask[] = [
      { kind: "review", always: true },
      { kind: "periodicals" },
      { kind: "discover" },
      { kind: "references", highlightId: library.highlight },
      { kind: "pitches" },
      { kind: "grounding", pitchId: library.pitch },
      { kind: "compile" },
      { kind: "upkeep" },
    ];
    faux.setResponses([]);
    for (const task of tasks) {
      const receipt = await runtime.run(alice.id, task);
      expect(receipt, task.kind).toMatchObject({ status: "skipped", runId: "" });
      expect(receipt.reason, task.kind).toContain("moved");
    }
    await untouched();
  });

  it("is passed over by every step of the schedule, also when a person asks for it now", async () => {
    const failed: string[] = [];
    for (const job of JOB_NAMES) {
      // The removals delete accounts that are due, and none of this test's is.
      for (const force of [false, true])
        await runJob(testEnv, job, force).catch((error) => failed.push(`${job}: ${error}`));
      await settleBackground();
    }
    queued.length = 0;
    expect(failed).toEqual([]);
    await untouched();
  }, 240_000);

  it("refuses the change under every door, where the statement is made", async () => {
    const moving = await memberEnv(testEnv, alice.id);
    expect(moving.DB).toBe(closed(testEnv.DB));
    await expect(
      new Library(moving.DB, alice.id).createItem("https://example.com/under-the-door"),
    ).rejects.toBeInstanceOf(LibraryMoving);
    // The register's tables are not the library: a session is still kept, a save still counted.
    expect(() => moving.DB.prepare("UPDATE users SET seen_at = ? WHERE id = ?")).not.toThrow();
    // A session of the database is the same database: it reads, and is refused the same.
    const session = moving.DB.withSession();
    expect(() => session.prepare("UPDATE items SET title = 'x' WHERE user_id = ?")).toThrow(
      LibraryMoving,
    );
    expect(() => moving.DB.exec("DELETE FROM items")).toThrow(LibraryMoving);
    // A read is prepared as ever. It is not run here: a session that ran leaves a table of the
    // runtime's own in the test database, which the tests that read every table's columns
    // are refused.
    expect(() =>
      session.prepare("SELECT COUNT(*) AS n FROM items WHERE user_id = ?"),
    ).not.toThrow();
    await untouched();
  });

  it("is changed again once it has arrived or was left where it was", async () => {
    await flag(alice.id, "shared");
    const response = await call(`/items/${library.item}`, {
      method: "PATCH",
      cookie: alice.cookie,
      body: JSON.stringify({ doNotProcess: true }),
    });
    expect(response.status).toBe(200);
    before = await kept(alice.id);
    await flag(alice.id, "moving");
  });
});

/** One pass over what is queued, as the queue's consumer makes it. */
async function drainOnce(attempts: number): Promise<("ack" | "retry")[]> {
  const { handleBatch } = await import("../src/pipeline");
  const bodies = queued.splice(0);
  const results: ("ack" | "retry")[] = [];
  for (const body of bodies) {
    let result: "ack" | "retry" = "retry";
    await handleBatch(
      {
        queue: "test",
        messages: [
          {
            id: crypto.randomUUID(),
            timestamp: new Date(),
            body,
            attempts,
            ack: () => {
              result = "ack";
            },
            retry: () => {
              result = "retry";
            },
          },
        ],
        ackAll() {},
        retryAll() {},
      } as unknown as MessageBatch<PipelineMessage>,
      testEnv,
    );
    results.push(result);
  }
  return results;
}

describe("a statement that changes a library", () => {
  it("is told from one that reads it, or changes the register", () => {
    const changes = [
      "INSERT INTO items (id) VALUES (?)",
      "INSERT OR IGNORE INTO tags (id) VALUES (?)",
      "insert or replace into notes (id) values (?)",
      "REPLACE INTO highlights (id) VALUES (?)",
      "UPDATE items SET title = ? WHERE id = ?",
      "UPDATE OR IGNORE items SET title = ?",
      "DELETE FROM items WHERE id = ?",
      'DELETE FROM "items" WHERE id = ?',
      "WITH gone AS (SELECT id FROM items) DELETE FROM highlights WHERE item_id IN gone",
      "INSERT INTO usage (id) VALUES (?); UPDATE items SET title = ?",
    ];
    for (const sql of changes) expect(changesLibrary(sql), sql).toBe(true);
    const leaves = [
      "SELECT * FROM items WHERE user_id = ?",
      "UPDATE users SET seen_at = ? WHERE id = ?",
      "INSERT INTO usage (id) VALUES (?)",
      "INSERT INTO sessions (token_hash) VALUES (?) ON CONFLICT DO UPDATE SET expires_at = ?",
      "DELETE FROM sessions WHERE user_id = ?",
      "SELECT updated_at FROM items",
    ];
    for (const sql of leaves) expect(changesLibrary(sql), sql).toBe(false);
    // However the table is written, and a table no list of ours has is refused too.
    const written = [
      "INSERT INTO main.items (id) VALUES (?)",
      'UPDATE "items" SET title = ?',
      "UPDATE [items] SET title = ?",
      "DELETE FROM `items` WHERE user_id = ?",
      'DELETE FROM main."items" WHERE user_id = ?',
      "INSERT INTO nowhere (id) VALUES (?)",
      "INSERT INTO usage (id) VALUES (?); DELETE FROM items",
    ];
    for (const sql of written) expect(changesLibrary(sql), sql).toBe(true);
  });

  it("is found in every statement of the source that names a library's table to change", () => {
    // The source's own statements: one that writes to a table of a store, by the reader the
    // places test uses, is one this guard refuses.
    const missed: string[] = [];
    let writes = 0;
    for (const { file, sql } of statements()) {
      const written = [...sql.matchAll(/\b(?:INTO|UPDATE|DELETE\s+FROM)\s+(\w+)/gi)]
        .map((match) => match[1] as string)
        .filter((table) => PLACE[table] === "store");
      if (written.length === 0) continue;
      writes++;
      if (!changesLibrary(sql)) missed.push(`${file}: ${sql.slice(0, 100)}`);
    }
    expect(writes).toBeGreaterThan(100);
    expect(missed).toEqual([]);
  });
});
