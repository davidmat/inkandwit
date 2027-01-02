/**
 * Milestone 17 (decision 323): the WebMCP module registers its tools when the browser has the API
 * and has no effect when it does not; every tool calls the generated API client, and none of them
 * archives, marks as read, unsubscribes, dismisses or deletes.
 */
import { cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Api, ApiError } from "./api";
import { CHANGED, onMarked } from "./events";
import { Notices } from "./Notices";
import { clearNotices } from "./notify";
import { emptyApi, makeItem } from "./testing";
import {
  itemTools,
  libraryTools,
  MAX_TEXT,
  type ModelContext,
  type ModelContextTool,
  modelContextOf,
  openTarget,
  pageTools,
  registerTools,
  useWebMcp,
} from "./webmcp";

const ANYWHERE = ["search_library", "save_link", "ask_librarian", "read_bulletin"];
const ON_ITEM = ["read_open_item", "highlight_open_item", "add_note_to_open_item"];
const ON_PAGE = ["read_open_page", "comment_on_open_page"];

const allTools = (api: Api) => [
  ...libraryTools(api),
  ...itemTools(api, "i1"),
  ...pageTools(api, "p1"),
];
const toolOf = (api: Api, name: string) => {
  const tool = allTools(api).find((t) => t.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return tool;
};

afterEach(() => {
  cleanup();
  clearNotices();
});

/** The API calls a tool may make: reads, and the WebMCP routes that only add. */
const ALLOWED = new Set([
  "search",
  "webmcpSave",
  "getItem",
  "getContent",
  "listHighlights",
  "webmcpHighlight",
  "webmcpNote",
  "webmcpPage",
  "webmcpComment",
  "webmcpAsk",
  "webmcpBulletin",
  "topics",
  "listCollections",
]);

/** An API whose every method records its name and answers with enough for each tool. */
function recordingApi(overrides: Partial<Record<keyof Api, unknown>> = {}): {
  api: Api;
  called: string[];
} {
  const called: string[] = [];
  const answers: Partial<Record<keyof Api, unknown>> = {
    search: { results: [], meaning: true },
    webmcpSave: { item: makeItem({ id: "i9" }), existing: false, activityId: "a-save" },
    getItem: makeItem({ id: "i1", title: "Open item" }),
    getContent: {
      blocks: [{ type: "paragraph", content: [{ text: "Backpressure slows the producer." }] }],
    },
    listHighlights: { highlights: [], notes: [] },
    webmcpHighlight: {
      highlight: { id: "h1", quote: "Backpressure" },
      note: null,
      activityId: "a-mark",
    },
    webmcpNote: { note: { id: "n1" }, activityId: "a-note" },
    webmcpPage: {
      id: "p1",
      kind: "concept",
      title: "Backpressure",
      summary: "",
      body: "Text [item:i1].",
      sources: [
        {
          type: "item",
          id: "i1",
          itemId: "i1",
          title: "Queues",
          url: "https://q.test",
          quote: null,
        },
      ],
    },
    webmcpComment: { commentId: "c1", activityId: "a-comment" },
    webmcpAsk: { answer: "Yes [item:i1].", citations: [], outside: null },
    webmcpBulletin: { cards: [], next: null },
    topics: { topics: [{ id: "t1", name: "Queues", description: "", items: 1 }] },
    listCollections: { collections: [{ id: "k1", name: "Papers" }] },
    ...overrides,
  };
  const base = emptyApi();
  const api = new Proxy(base, {
    get(_target, name: string) {
      return (..._args: unknown[]) => {
        called.push(name);
        const answer = answers[name as keyof Api];
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer ?? null);
      };
    },
  });
  return { api, called };
}

/** A fake model context that keeps what is registered until its signal aborts. */
function fakeContext() {
  const tools = new Map<string, ModelContextTool>();
  const context: ModelContext = {
    registerTool(tool, options) {
      tools.set(tool.name, tool);
      options?.signal?.addEventListener("abort", () => tools.delete(tool.name));
      return Promise.resolve();
    },
  };
  return { context, tools };
}

const INPUT: Record<string, Record<string, unknown>> = {
  search_library: { query: "backpressure", topic: "queues", collection: "papers" },
  save_link: { url: "https://example.com/new" },
  highlight_open_item: { quote: "Backpressure" },
  add_note_to_open_item: { note: "Worth a page." },
  comment_on_open_page: { kind: "question", comment: "Is this current?" },
  ask_librarian: { question: "What do I know about queues?" },
};

describe("WebMCP", () => {
  it("has no effect in a browser without the API", () => {
    expect(modelContextOf(document)).toBeNull();
    const { api, called } = recordingApi();
    const stop = registerTools(allTools(api), modelContextOf());
    expect(() => stop()).not.toThrow();
    expect(called).toEqual([]);
  });

  it("finds the API on document", () => {
    const { context } = fakeContext();
    expect(modelContextOf({ modelContext: context } as never)).toBe(context);
  });

  it("offers nothing while signed out, and an item's tools only while one is open", async () => {
    const { context, tools } = fakeContext();
    Object.assign(document, { modelContext: context });
    try {
      const { api } = recordingApi();
      const offered = (names: string[]) =>
        vi.waitFor(() => expect([...tools.keys()].sort()).toEqual([...names].sort()));
      const { rerender, unmount } = renderHook(
        (at: { signedIn: boolean; path: string }) => useWebMcp(api, at.signedIn, at.path),
        { initialProps: { signedIn: false, path: "/items/i1" } },
      );
      await offered([]);
      rerender({ signedIn: true, path: "/" });
      await offered(ANYWHERE);
      rerender({ signedIn: true, path: "/items/i1" });
      await offered([...ANYWHERE, ...ON_ITEM]);
      rerender({ signedIn: true, path: "/encyclopedia/p1" });
      await offered([...ANYWHERE, ...ON_PAGE]);
      rerender({ signedIn: false, path: "/encyclopedia/p1" });
      await offered([]);
      unmount();
    } finally {
      Reflect.deleteProperty(document, "modelContext");
    }
  });

  it("has tools that only read or add, each through the API client", async () => {
    const { api, called } = recordingApi();
    const tools = allTools(api);
    expect(tools.map((t) => t.name)).toEqual([...ANYWHERE, ...ON_ITEM, ...ON_PAGE]);
    for (const tool of tools) {
      // Nothing in a tool's name or description offers a move away or a removal.
      expect(`${tool.name} ${tool.description}`).not.toMatch(
        /\b(archiv|mark.*done|unsubscrib|dismiss|delet|remov)/i,
      );
      const before = called.length;
      const answer = (await tool.execute(INPUT[tool.name] ?? {})) as Record<string, unknown>;
      // What it says it answers is what it answers.
      const said = tool.outputSchema as { properties: object; required: string[] };
      for (const key of Object.keys(answer)) expect(said.properties, tool.name).toHaveProperty(key);
      for (const key of said.required) expect(answer, tool.name).toHaveProperty(key);
      const made = called.slice(before);
      expect(made.length, `${tool.name} calls the API`).toBeGreaterThan(0);
      for (const name of made) expect(ALLOWED, `${tool.name} called ${name}`).toContain(name);
    }
    // Every call the tools made is a read or a WebMCP add: nothing else in the client was used.
    expect(new Set(called)).toEqual(ALLOWED);
  });

  it("marks the reading tools read-only and their content untrusted", () => {
    const tools = allTools(recordingApi().api);
    const reading = tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name);
    expect(reading).toEqual([
      "search_library",
      "read_bulletin",
      "read_open_item",
      "read_open_page",
    ]);
    for (const tool of tools)
      if (tool.annotations?.readOnlyHint) expect(tool.annotations.untrustedContentHint).toBe(true);
  });

  it("tells the owner of each change, in a notice that undoes it (#1046)", async () => {
    const undone: string[] = [];
    const { api } = recordingApi();
    const undoing = new Proxy(api, {
      get: (target, name: keyof Api) =>
        name === "undo" ? async (id: string) => undone.push(id) : target[name],
    });
    render(createElement(Notices));
    const changed = vi.fn();
    const followed = vi.fn();
    window.addEventListener(CHANGED, changed);
    const deaf = [onMarked("i1", followed), onMarked("p1", followed)];
    for (const [name, words, record, marks] of [
      ["save_link", /The browser's agent saved/, "a-save", 0],
      ["highlight_open_item", /The browser's agent highlighted “Backpressure”/, "a-mark", 2],
      ["add_note_to_open_item", /The browser's agent added a note: “Worth a page/, "a-note", 2],
      ["comment_on_open_page", /The browser's agent commented on this page/, "a-comment", 2],
    ] as const) {
      changed.mockClear();
      followed.mockClear();
      await toolOf(undoing, name).execute(INPUT[name] ?? {});
      expect(await screen.findByText(words)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: /Undo/ }));
      await vi.waitFor(() => expect(screen.queryByText(words)).toBeNull());
      expect(undone.pop()).toBe(record);
      // The lists and the open page follow the change, and its undo.
      expect(changed, name).toHaveBeenCalledTimes(2);
      expect(followed, name).toHaveBeenCalledTimes(marks);
    }
    window.removeEventListener(CHANGED, changed);
    for (const stop of deaf) stop();
  });

  it("says nothing of a page that was saved before", async () => {
    const { api } = recordingApi({
      webmcpSave: { item: makeItem({ id: "i9" }), existing: true, activityId: null },
    });
    render(createElement(Notices));
    await toolOf(api, "save_link").execute(INPUT.save_link ?? {});
    expect(screen.queryByText(/The browser's agent/)).toBeNull();
  });

  it("says that the Librarian is asked, with the way to Chat (#1046)", async () => {
    let answer = (_: unknown) => {};
    const waiting = new Promise((resolve) => {
      answer = resolve;
    });
    const api = { ...emptyApi(), webmcpAsk: () => waiting } as unknown as Api;
    render(createElement(Notices));
    const asked = toolOf(api, "ask_librarian").execute({ question: "What do I know?" });
    expect(await screen.findByText(/is asking your Librarian/)).toBeTruthy();
    answer({ answer: "Much.", citations: [], outside: null });
    await asked;
    expect(await screen.findByText(/asked your Librarian a question/)).toBeTruthy();
    expect(screen.queryByText(/is asking/)).toBeNull();
    expect(screen.getByRole("link", { name: "Open Chat" }).getAttribute("href")).toBe("/chat");
  });

  it("stops before a change once the agent no longer waits, and passes its signal on", async () => {
    const { api, called } = recordingApi();
    const given: unknown[] = [];
    const heard = new Proxy(api, {
      get: (target, name: keyof Api) =>
        name === "webmcpAsk"
          ? async (_question: string, signal: AbortSignal) => {
              given.push(signal);
              return { answer: "", citations: [], outside: null };
            }
          : target[name],
    });
    const { signal } = new AbortController();
    await toolOf(heard, "ask_librarian").execute({ question: "Why?" }, { signal });
    expect(given).toEqual([signal]);
    await expect(
      toolOf(api, "highlight_open_item").execute({ quote: "x" }, { signal: AbortSignal.abort() }),
    ).rejects.toThrow();
    expect(called).toEqual([]);
  });

  it("reads a long item to its end, with what its pictures show (#1047)", async () => {
    const long = "word ".repeat(MAX_TEXT / 4);
    const { api } = recordingApi({
      getContent: {
        blocks: [
          { type: "paragraph", content: [{ text: long }] },
          { type: "image", src: "https://e.test/a.png", alt: "", description: "A chart of queues" },
        ],
      },
    });
    const read = toolOf(api, "read_open_item");
    let text = "";
    let offset: number | null = 0;
    for (let parts = 0; offset !== null && parts < 5; parts++) {
      const part = (await read.execute({ offset })) as { text: string; nextOffset: number | null };
      text += part.text;
      offset = part.nextOffset;
    }
    expect(offset).toBeNull();
    expect(text).toContain(long.trim());
    expect(text).toContain("A chart of queues");
  });

  it("narrows a search by the names the owner uses", async () => {
    const asked: unknown[] = [];
    const { api } = recordingApi();
    const heard = new Proxy(api, {
      get: (target, name: keyof Api) =>
        name === "search"
          ? async (query: unknown) => {
              asked.push(query);
              return { results: [], meaning: true };
            }
          : target[name],
    });
    const find = toolOf(heard, "search_library");
    await find.execute({
      query: "q",
      topic: "queues",
      collection: "papers",
      type: "pdf",
      limit: 5,
    });
    expect(asked).toEqual([{ q: "q", type: "pdf", topic: "t1", collection: "k1", limit: 5 }]);
    await expect(find.execute({ query: "q", topic: "Ponds" })).rejects.toThrow(/no Topic “Ponds”/);
  });

  it("tells an item without content from a failed read", async () => {
    const tool = (api: Api) => toolOf(api, "read_open_item");
    const pending = recordingApi({ getContent: new ApiError(404, "No content yet") }).api;
    expect(await tool(pending).execute({})).toMatchObject({ contentAvailable: false, text: "" });
    const signedOut = recordingApi({ getContent: new ApiError(401, "Sign in") }).api;
    await expect(tool(signedOut).execute({})).rejects.toThrow(/Sign in/);
    expect(await tool(recordingApi().api).execute({})).toMatchObject({ contentAvailable: true });
  });

  it("shares nothing of an item marked do not process, nor the owner's page notes (#244)", async () => {
    const { api, called } = recordingApi({
      getItem: makeItem({ id: "i1", title: "Private", doNotProcess: true }),
      search: {
        results: [
          {
            kind: "item",
            id: "i1",
            itemId: "i1",
            title: "Private",
            snippet: "secret text",
            withheld: true,
          },
          { kind: "note", id: "n9", itemId: null, title: "Page", snippet: "my page note" },
          { kind: "item", id: "i2", itemId: "i2", title: "Open", snippet: "open text" },
        ],
        meaning: true,
      },
    } as never);
    const tools = Object.fromEntries(allTools(api).map((t) => [t.name, t]));
    const item = await tools.read_open_item?.execute({});
    expect(item).toMatchObject({ doNotProcess: true });
    expect(item).not.toHaveProperty("text");
    expect(called).not.toContain("getContent");
    expect(called).not.toContain("listHighlights");
    const found = JSON.stringify(await tools.search_library?.execute({ query: "x" }));
    expect(found).not.toContain("secret text");
    // Not even its title or id.
    expect(found).not.toContain("Private");
    expect(found).not.toContain('"i1"');
    expect(found).not.toContain("my page note");
    expect(found).toContain("open text");
  });

  it("knows the open item or page from the address", () => {
    expect(openTarget("/items/abc")).toEqual({ item: "abc" });
    expect(openTarget("/encyclopedia/p%201")).toEqual({ page: "p 1" });
    // A malformed address reads as nothing open, not as an error.
    expect(openTarget("/items/%E0%A4%A")).toEqual({});
    expect(openTarget("/library")).toEqual({});
  });
});
