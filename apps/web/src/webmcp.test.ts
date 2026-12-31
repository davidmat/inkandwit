/**
 * Milestone 17 (decision 323): the WebMCP module registers its tools when the browser has the API
 * and has no effect when it does not; every tool calls the generated API client, and none of them
 * archives, marks as read, unsubscribes, dismisses or deletes.
 */
import { describe, expect, it, vi } from "vitest";
import { type Api, ApiError } from "./api";
import { emptyApi, makeItem } from "./testing";
import {
  enableOriginTrial,
  type ModelContext,
  type ModelContextTool,
  modelContextOf,
  openTarget,
  registerWebMcp,
  webMcpTools,
} from "./webmcp";

const TOOLS = [
  "search_library",
  "save_link",
  "read_open_item",
  "highlight_open_item",
  "add_note_to_open_item",
  "read_open_page",
  "comment_on_open_page",
  "ask_librarian",
  "read_bulletin",
];

/** The API calls a tool may make: reads, and the WebMCP routes that only add. */
const ALLOWED = new Set([
  "search",
  "webmcpSave",
  "getItem",
  "getContent",
  "listHighlights",
  "webmcpHighlight",
  "webmcpNote",
  "page",
  "webmcpComment",
  "webmcpAsk",
  "bulletin",
]);

/** An API whose every method records its name and answers with enough for each tool. */
function recordingApi(overrides: Partial<Record<keyof Api, unknown>> = {}): {
  api: Api;
  called: string[];
} {
  const called: string[] = [];
  const answers: Partial<Record<keyof Api, unknown>> = {
    search: { results: [], meaning: true },
    webmcpSave: { item: makeItem({ id: "i9" }), existing: false },
    getItem: makeItem({ id: "i1", title: "Open item" }),
    getContent: {
      blocks: [{ type: "paragraph", content: [{ text: "Backpressure slows the producer." }] }],
    },
    listHighlights: { highlights: [], notes: [] },
    webmcpHighlight: { highlight: { id: "h1", quote: "Backpressure" }, note: null },
    webmcpNote: { note: { id: "n1" } },
    page: {
      id: "p1",
      kind: "concept",
      title: "Backpressure",
      summary: "",
      body: "Text [item:i1].",
      citations: [],
      notes: [{ id: "secret", body: "never shown to a model" }],
    },
    webmcpComment: { commentId: "c1" },
    webmcpAsk: { answer: "Yes [item:i1].", citations: [], outside: null },
    bulletin: { cards: [], next: null },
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
  search_library: { query: "backpressure" },
  save_link: { url: "https://example.com/new" },
  highlight_open_item: { quote: "Backpressure" },
  add_note_to_open_item: { note: "Worth a page." },
  comment_on_open_page: { kind: "question", comment: "Is this current?" },
  ask_librarian: { question: "What do I know about queues?" },
};

describe("WebMCP", () => {
  it("has no effect in a browser without the API", () => {
    expect(modelContextOf(document, navigator)).toBeNull();
    const { api, called } = recordingApi();
    const stop = registerWebMcp(api, () => "/items/i1", modelContextOf());
    expect(() => stop()).not.toThrow();
    expect(called).toEqual([]);
  });

  it("finds the API on document, or on navigator in older Chrome", () => {
    const { context } = fakeContext();
    expect(modelContextOf({ modelContext: context } as never, {} as Navigator)).toBe(context);
    expect(modelContextOf({} as Document, { modelContext: context } as never)).toBe(context);
  });

  it("registers every tool when the browser has the API, and takes them away again", async () => {
    const { context, tools } = fakeContext();
    const stop = registerWebMcp(recordingApi().api, () => "/", context);
    await vi.waitFor(() => expect([...tools.keys()].sort()).toEqual([...TOOLS].sort()));
    stop();
    expect(tools.size).toBe(0);
  });

  it("has tools that only read or add, each through the API client", async () => {
    const { api, called } = recordingApi();
    let path = "/items/i1";
    const tools = webMcpTools(api, () => path);
    expect(tools.map((t) => t.name)).toEqual(TOOLS);
    for (const tool of tools) {
      // Nothing in a tool's name or description offers a move away or a removal.
      expect(`${tool.name} ${tool.description}`).not.toMatch(
        /\b(archiv|mark.*done|unsubscrib|dismiss|delet|remov)/i,
      );
      path = tool.name.includes("page") ? "/encyclopedia/p1" : "/items/i1";
      const before = called.length;
      await tool.execute(INPUT[tool.name] ?? {});
      const made = called.slice(before);
      expect(made.length, `${tool.name} calls the API`).toBeGreaterThan(0);
      for (const name of made) expect(ALLOWED, `${tool.name} called ${name}`).toContain(name);
    }
    // Every call the tools made is a read or a WebMCP add: nothing else in the client was used.
    expect(new Set(called)).toEqual(ALLOWED);
  });

  it("marks the reading tools read-only and their content untrusted", () => {
    const tools = webMcpTools(recordingApi().api, () => "/");
    const reading = tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name);
    expect(reading).toEqual([
      "search_library",
      "read_open_item",
      "read_open_page",
      "read_bulletin",
    ]);
    for (const tool of tools)
      if (tool.annotations?.readOnlyHint) expect(tool.annotations.untrustedContentHint).toBe(true);
  });

  it("acts on what is open, and says so when nothing is", async () => {
    const { api, called } = recordingApi();
    let path = "/library";
    const tools = Object.fromEntries(webMcpTools(api, () => path).map((t) => [t.name, t]));
    await expect(tools.read_open_item?.execute({})).rejects.toThrow(/No item is open/);
    await expect(
      tools.comment_on_open_page?.execute(INPUT.comment_on_open_page ?? {}),
    ).rejects.toThrow(/No Encyclopedia page is open/);
    path = "/encyclopedia/p1";
    const page = (await tools.read_open_page?.execute({})) as Record<string, unknown>;
    // The owner's notes on a page are never shown to a model.
    expect(JSON.stringify(page)).not.toContain("never shown");
    path = "/items/i1";
    const item = (await tools.read_open_item?.execute({})) as { text: string; title: string };
    expect(item).toMatchObject({ title: "Open item", text: "Backpressure slows the producer." });
    expect(called).not.toContain("webmcpComment");
  });

  it("tells an item without content from a failed read", async () => {
    const tool = (api: Api) =>
      webMcpTools(api, () => "/items/i1").find((t) => t.name === "read_open_item");
    const pending = recordingApi({ getContent: new ApiError(404, "No content yet") }).api;
    expect(await tool(pending)?.execute({})).toMatchObject({ contentAvailable: false, text: "" });
    const signedOut = recordingApi({ getContent: new ApiError(401, "Sign in") }).api;
    await expect(tool(signedOut)?.execute({})).rejects.toThrow(/Sign in/);
    expect(await tool(recordingApi().api)?.execute({})).toMatchObject({ contentAvailable: true });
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
    const tools = Object.fromEntries(webMcpTools(api, () => "/items/i1").map((t) => [t.name, t]));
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

  it("adds the environment's origin-trial token once", () => {
    enableOriginTrial(undefined);
    expect(document.head.querySelector('meta[http-equiv="origin-trial"]')).toBeNull();
    enableOriginTrial("token-1");
    enableOriginTrial("token-2");
    const metas = document.head.querySelectorAll('meta[http-equiv="origin-trial"]');
    expect(metas).toHaveLength(1);
    expect(metas[0]?.getAttribute("content")).toBe("token-1");
  });
});
