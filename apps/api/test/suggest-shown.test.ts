/**
 * What the Librarian may suggest in a run of its own (decision 1593): an entry or an address the
 * run was shown, under the title its source gives it. Tried in the database and in a store.
 */
import { env } from "cloudflare:test";
import { AcquisitionList } from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { memoryRunNotes, noteShown, type Shown } from "../src/agent/run-notes";
import type { AgentTaskKind } from "../src/agent/runtime";
import { librarianTools, type ToolHost } from "../src/agent/tools";
import { memberEnv } from "../src/store/remote";
import { newId } from "../src/util";
import { call, createUser, gateway, resetModels, testEnv } from "./helpers";
import { moveToStore } from "./store-copy";

beforeEach(() => {
  resetModels();
});

const SHOWN = "https://papers.example/at-least-once";
const OTHER = "https://elsewhere.example/at-least-once";

describe.each(["the database", "a store"])("a suggestion, with the library in %s", (where) => {
  async function setup() {
    const { id, cookie } = await createUser();
    const at = Date.now();
    const item = newId();
    const entries = { shown: newId(), other: newId() };
    const source = newId();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO items (id, user_id, url, title, status, created_at, updated_at) VALUES (?, ?, ?, 'Duplicate deliveries', 'ready', ?, ?)",
      ).bind(item, id, `https://mine.example/${item}`, at, at),
      env.DB.prepare(
        "INSERT INTO highlights (id, user_id, item_id, quote, prefix, suffix, created_at, updated_at) VALUES (?, ?, ?, 'my own seven words about a storm', '', '', ?, ?)",
      ).bind(newId(), id, item, at, at),
      env.DB.prepare(
        "INSERT INTO sources (id, user_id, kind, address, title, status, next_check_at, created_at, updated_at) VALUES (?, ?, 'feed', 'https://feed.example/', 'A feed', 'ok', ?, ?, ?)",
      ).bind(source, id, at + 1e9, at, at),
      ...Object.entries(entries).map(([name, entry]) =>
        env.DB.prepare(
          "INSERT INTO entries (id, user_id, source_id, key, url, title, sort_at, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ).bind(
          entry,
          id,
          source,
          entry,
          `https://feed.example/${name}`,
          `The ${name} entry`,
          at,
          at + 1e9,
          at,
          at,
        ),
      ),
    ]);
    if (where === "a store") await moveToStore(id);
    const own = await memberEnv(testEnv, id);

    /** One run of a kind, which was shown this. */
    const run = (kind: AgentTaskKind, shown?: Shown) => {
      const notes = memoryRunNotes();
      const runId = newId();
      if (shown) noteShown(notes, runId, shown);
      const tools = librarianTools({
        env: () => own,
        userId: () => id,
        notes,
        run: () => ({ id: runId, kind, highlightId: null }),
      } as unknown as ToolHost);
      return async (name: string, args: Record<string, unknown>) =>
        JSON.stringify(
          await tools
            .find((t) => t.name === name)
            ?.execute(args as never, { conversationId: "c" } as never, {} as never),
        );
    };
    const suggestion = {
      title: "A title of the model's",
      because: [{ type: "item", id: item }],
      reason: "Goes past your Duplicate deliveries piece: why consumers must be idempotent.",
    };
    const kept = async () =>
      AcquisitionList.parse(
        await (await call("/acquisitions", { cookie })).json(),
      ).acquisitions.map(({ url, title }) => ({ url, title }));
    return { entries, run, suggestion, kept };
  }

  it("from new entries is one of those entries", async () => {
    const t = await setup();
    const tool = t.run("periodicals", { entries: [t.entries.shown] });
    for (const not of [
      { entryId: t.entries.other },
      { url: OTHER },
      { url: "https://feed.example/shown" },
    ])
      expect(await tool("propose_acquisition", { ...t.suggestion, ...not })).toMatch(
        /suggest an entry from the list/,
      );
    await tool("propose_acquisition", { ...t.suggestion, entryId: t.entries.shown });
    expect(await t.kept()).toEqual([
      { url: "https://feed.example/shown", title: "The shown entry" },
    ]);
  });

  it("from a highlighted passage is one of its references", async () => {
    const t = await setup();
    const tool = t.run("references", { addresses: [{ url: SHOWN, title: "the paper" }] });
    for (const url of [OTHER, `${SHOWN}?q=more`, `${SHOWN}/more`])
      expect(await tool("propose_acquisition", { ...t.suggestion, url })).toMatch(
        /only an address you were shown/,
      );
    await tool("propose_acquisition", { ...t.suggestion, url: SHOWN });
    expect(await t.kept()).toEqual([{ url: SHOWN, title: "the paper" }]);
  });

  it.each(["discover", "upkeep"] as const)("in a %s run is what a search found", async (kind) => {
    const t = await setup();
    const tool = t.run(kind);
    const url = "https://queues.example/backpressure-in-practice";
    expect(await tool("propose_acquisition", { ...t.suggestion, url })).toMatch(
      /only an address you were shown/,
    );
    await tool("search_web", { query: "queue backpressure" });
    expect(await tool("propose_acquisition", { ...t.suggestion, url: OTHER })).toMatch(
      /only an address you were shown/,
    );
    await tool("propose_acquisition", { ...t.suggestion, url });
    expect(await t.kept()).toEqual([
      { url, title: "Backpressure in practice: keeping queues healthy" },
    ]);
  });

  it("is an address and no text", async () => {
    const t = await setup();
    const long = `https://long.example/?q=${"a".repeat(1000)}`;
    const quoting = "https://quoting.example/my-own-seven%20words+about_a-storm";
    gateway.webResults = { items: [long, quoting].map((url) => ({ url, title: "A result" })) };
    const tool = t.run("discover");
    await tool("search_web", { query: "queue backpressure" });
    for (const url of [long, quoting])
      expect(await tool("propose_acquisition", { ...t.suggestion, url })).toMatch(
        /carries more than an address/,
      );
    expect(await t.kept()).toEqual([]);
  });
});
