// @vitest-environment node
/**
 * WebMCP in a real browser (milestone 17, decision 323). Chromium with WebMCP turned on (the
 * flag the origin trial stands in for) lists the web app's tools to its agent, and running one
 * calls the API through the generated client; without WebMCP the app loads and registers
 * nothing. The API is answered by Playwright, so the test runs offline.
 */
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });

const API = "https://api.library.test";
const WEB = "https://library.test";

let script = "";
const browsers: Browser[] = [];

async function launch(webmcp: boolean): Promise<Browser> {
  const browser = await chromium.launch({
    // Full Chromium in its new headless mode, not the headless shell, as the owner's Chrome runs.
    ...(process.env.PLAYWRIGHT_CHROMIUM_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
      : { channel: "chromium" }),
    args: webmcp ? ["--enable-blink-features=WebMCP"] : [],
  });
  browsers.push(browser);
  return browser;
}

beforeAll(async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("./webmcp-harness.ts", import.meta.url))],
    bundle: true,
    format: "esm",
    target: "chrome125",
    define: { "process.env.NODE_ENV": '"production"' },
    write: false,
  });
  script = bundle.outputFiles[0]?.text ?? "";
}, 120_000);

afterAll(async () => {
  for (const browser of browsers) await browser.close();
});

interface Call {
  method: string;
  path: string;
  body: string | null;
}

async function open(browser: Browser, path: string): Promise<{ page: Page; calls: Call[] }> {
  const page = await browser.newPage();
  const calls: Call[] = [];
  await page.route(`${WEB}/**`, (route) => {
    const url = new URL(route.request().url());
    return url.pathname === "/harness.js"
      ? route.fulfill({ contentType: "text/javascript", body: script })
      : route.fulfill({
          contentType: "text/html",
          body: '<!DOCTYPE html><div id="root"></div><script type="module" src="/harness.js"></script>',
        });
  });
  await page.route(`${API}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const cors = {
      "Access-Control-Allow-Origin": WEB,
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE",
    };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    calls.push({ method: request.method(), path: url.pathname, body: request.postData() });
    const json = (body: unknown, status = 200) =>
      route.fulfill({
        status,
        headers: cors,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    if (url.pathname === "/webmcp/items/i1/highlights")
      return json(
        {
          highlight: {
            id: "h1",
            itemId: "i1",
            kind: "text",
            quote: "Backpressure",
            prefix: "",
            suffix: "",
            position: null,
            time: null,
            rects: null,
            capture: null,
            createdAt: 1,
            updatedAt: 1,
          },
          note: null,
          activityId: "a1",
        },
        201,
      );
    if (url.pathname === "/search")
      return json({
        results: [
          {
            kind: "highlight",
            id: "h1",
            itemId: "i1",
            title: "Queues",
            snippet: "Backpressure",
            matchedBy: ["keyword"],
            score: 1,
          },
        ],
        meaning: true,
      });
    if (url.pathname === "/webmcp/bulletin") return json({ cards: [], next: null });
    return json({ error: `unexpected ${request.method()} ${url.pathname}` }, 404);
  });
  await page.goto(`${WEB}${path}`);
  await page.waitForSelector("body[data-webmcp]", { state: "attached" });
  return { page, calls };
}

describe("WebMCP in Chromium", () => {
  it("lists the tools to the browser's agent and runs them through the API client", async () => {
    const { page, calls } = await open(await launch(true), "/items/i1");
    expect(await page.getAttribute("body", "data-webmcp")).toBe("on");
    const tools = await page.evaluate(async () => {
      const context = (
        document as unknown as {
          modelContext: {
            getTools(): Promise<{ name: string; annotations: Record<string, boolean> | null }[]>;
          };
        }
      ).modelContext;
      for (let i = 0; i < 50; i++) {
        const list = await context.getTools();
        if (list.length >= 7)
          return list.map((t) => ({
            name: t.name,
            readOnly: t.annotations?.readOnlyHint ?? false,
          }));
        await new Promise((r) => setTimeout(r, 20));
      }
      return [];
    });
    expect(tools.map((t) => t.name).sort()).toEqual([
      "add_note_to_open_item",
      "ask_librarian",
      "highlight_open_item",
      "read_bulletin",
      "read_open_item",
      "save_link",
      "search_library",
    ]);
    expect(
      tools
        .filter((t) => t.readOnly)
        .map((t) => t.name)
        .sort(),
    ).toEqual(["read_bulletin", "read_open_item", "search_library"]);
    const result = await page.evaluate(async () => {
      const context = (
        document as unknown as {
          modelContext: {
            getTools(): Promise<{ name: string }[]>;
            executeTool(tool: unknown, input: unknown): Promise<unknown>;
          };
        }
      ).modelContext;
      const tool = (await context.getTools()).find((t) => t.name === "highlight_open_item");
      return context.executeTool(tool, { quote: "Backpressure", reason: "The key term" });
    });
    expect(JSON.parse(String(result))).toEqual({ highlightId: "h1", quote: "Backpressure" });
    expect(calls).toEqual([
      {
        method: "POST",
        path: "/webmcp/items/i1/highlights",
        body: JSON.stringify({ quote: "Backpressure", reason: "The key term" }),
      },
    ]);
  });

  it("runs a tool with an enum input and one with no input through Chromium", async () => {
    const { page, calls } = await open(await launch(true), "/items/i1");
    const results = await page.evaluate(async () => {
      const context = (
        document as unknown as {
          modelContext: {
            getTools(): Promise<{ name: string }[]>;
            executeTool(tool: unknown, input: unknown): Promise<unknown>;
          };
        }
      ).modelContext;
      let tools: { name: string }[] = [];
      for (let i = 0; i < 50 && tools.length < 7; i++) {
        tools = await context.getTools();
        await new Promise((r) => setTimeout(r, 20));
      }
      const run = (name: string, input: unknown) =>
        context.executeTool(
          tools.find((t) => t.name === name),
          input,
        );
      return [
        await run("search_library", { query: "backpressure", kind: "highlight" }),
        await run("read_bulletin", {}),
      ];
    });
    expect(results.map((r) => JSON.parse(String(r)))).toEqual([
      {
        results: [
          { kind: "highlight", id: "h1", itemId: "i1", title: "Queues", snippet: "Backpressure" },
        ],
      },
      { cards: [], next: null },
    ]);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /search",
      "GET /webmcp/bulletin",
    ]);
  });

  it("registers nothing in a browser without WebMCP", async () => {
    const { page, calls } = await open(await launch(false), "/items/i1");
    expect(await page.getAttribute("body", "data-webmcp")).toBe("off");
    expect(await page.evaluate(() => "modelContext" in document)).toBe(false);
    expect(calls).toEqual([]);
  });
});
