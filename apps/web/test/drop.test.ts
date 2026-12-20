// @vitest-environment node
/**
 * Drag and drop in a real browser (milestones 11 and 12): dragging links or a file over the
 * Library, a Collection or the Encyclopedia shows the overlay, and releasing saves through the API client; on a Collection the
 * saved item is also added to it. The API is answered by Playwright, so the test runs offline.
 */
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { type Browser, chromium, type JSHandle, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Each test drives a real browser; the first one also waits for Chromium to start.
vi.setConfig({ testTimeout: 30_000 });

const API = "https://api.library.test";
const WEB = "https://library.test";

let browser: Browser;
let script = "";

beforeAll(async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("./drop-harness.tsx", import.meta.url))],
    bundle: true,
    format: "esm",
    target: "chrome125",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    write: false,
  });
  script = bundle.outputFiles[0]?.text ?? "";
  browser = await chromium.launch(
    process.env.PLAYWRIGHT_CHROMIUM_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
      : {},
  );
}, 120_000);

afterAll(async () => {
  await browser?.close();
});

interface Call {
  method: string;
  path: string;
  body: string | null;
}

/** Opens the harness with an API that saves links and uploads, and records every call. */
async function open(hash = ""): Promise<{ page: Page; calls: Call[] }> {
  const page = await browser.newPage();
  const calls: Call[] = [];
  let saved = 0;
  await page.route(`${WEB}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    return path === "/harness.js"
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
    if (url.pathname === "/items" && request.method() === "GET")
      return json({ items: [], next: null });
    if (url.pathname === "/shelves")
      return json({ reading: 0, reference: 0, done: 0, stacks: 0, all: 0, deleted: 0 });
    if (url.pathname === "/up-next") return json({ entries: [] });
    if (url.pathname === "/encyclopedia")
      return json({ kinds: [], topics: [], recent: [], total: 0 });
    if (url.pathname === "/collections/c1" && request.method() === "GET")
      return json({
        collection: {
          id: "c1",
          name: "Sync engines",
          notForPublication: false,
          createdAt: 1,
          updatedAt: 1,
        },
        items: [],
      });
    if ((url.pathname === "/items" || url.pathname === "/uploads") && request.method() === "POST") {
      saved++;
      return json(
        {
          id: `new${saved}`,
          type: url.pathname === "/uploads" ? "pdf" : "article",
          status: "queued",
        },
        201,
      );
    }
    if (url.pathname === "/collections/c1/items" && request.method() === "POST")
      return route.fulfill({ status: 204, headers: cors });
    return json({ error: `unexpected ${request.method()} ${url.pathname}` }, 404);
  });
  await page.goto(`${WEB}/${hash}`);
  return { page, calls };
}

/** A DataTransfer built in the page, holding links as text or a PDF file. */
function transfer(page: Page, what: { links?: string[]; pdf?: string }): Promise<JSHandle> {
  return page.evaluateHandle(({ links, pdf }) => {
    const data = new DataTransfer();
    if (links) {
      data.setData("text/uri-list", links.join("\r\n"));
      data.setData("text/plain", links.join("\n"));
    }
    if (pdf) data.items.add(new File(["%PDF-1.4"], pdf, { type: "application/pdf" }));
    return data;
  }, what);
}

async function drag(page: Page, data: JSHandle) {
  await page.dispatchEvent("body", "dragenter", { dataTransfer: data });
  await page.dispatchEvent("body", "dragover", { dataTransfer: data });
}

describe("dropping onto the Library", () => {
  it("shows the overlay while dragging and saves a list of links on release", async () => {
    const { page, calls } = await open();
    await page.getByRole("navigation", { name: "Reading views" }).waitFor();
    const data = await transfer(page, {
      links: ["https://example.com/one", "https://example.com/two"],
    });
    await drag(page, data);
    const overlay = page.getByTestId("drop-overlay");
    await overlay.waitFor();
    expect(await overlay.textContent()).toBe("Drop to save to your Library");
    await page.dispatchEvent("body", "drop", { dataTransfer: data });
    await page.getByText("Saved 2 items.").waitFor();
    expect(await overlay.count()).toBe(0);
    const saves = calls.filter((c) => c.method === "POST" && c.path === "/items");
    expect(saves.map((c) => JSON.parse(c.body ?? "{}"))).toEqual([
      { url: "https://example.com/one" },
      { url: "https://example.com/two" },
    ]);
    await page.close();
  });

  it("saves a dropped PDF file", async () => {
    const { page, calls } = await open();
    await page.getByRole("navigation", { name: "Reading views" }).waitFor();
    const data = await transfer(page, { pdf: "paper.pdf" });
    await drag(page, data);
    await page.getByTestId("drop-overlay").waitFor();
    await page.dispatchEvent("body", "drop", { dataTransfer: data });
    await page.getByText("Saved 1 item.").waitFor();
    expect(calls.filter((c) => c.method === "POST" && c.path === "/uploads")).toHaveLength(1);
    await page.close();
  });
});

describe("dropping onto a Collection", () => {
  it("saves the link and adds it to the Collection", async () => {
    const { page, calls } = await open("#collection=c1");
    await page.getByRole("heading", { level: 1, name: "Sync engines" }).waitFor();
    const data = await transfer(page, { links: ["https://example.com/crdt"] });
    await drag(page, data);
    const overlay = page.getByTestId("drop-overlay");
    await overlay.waitFor();
    expect(await overlay.textContent()).toBe("Drop to save to “Sync engines”");
    await page.dispatchEvent("body", "drop", { dataTransfer: data });
    await page.getByText("Saved 1 item.").waitFor();
    const added = calls.find((c) => c.method === "POST" && c.path === "/collections/c1/items");
    expect(JSON.parse(added?.body ?? "{}")).toEqual({ itemId: "new1" });
    await page.close();
  });
});

describe("dropping onto the Encyclopedia", () => {
  it("saves the link to the Library", async () => {
    const { page, calls } = await open("#encyclopedia");
    await page.getByRole("form", { name: "Search the Encyclopedia" }).waitFor();
    const data = await transfer(page, { links: ["https://example.com/wiki"] });
    await drag(page, data);
    const overlay = page.getByTestId("drop-overlay");
    await overlay.waitFor();
    expect(await overlay.textContent()).toBe("Drop to save to your Library");
    await page.dispatchEvent("body", "drop", { dataTransfer: data });
    await page.getByText("Saved 1 item.").waitFor();
    const saves = calls.filter((c) => c.method === "POST" && c.path === "/items");
    expect(saves.map((c) => JSON.parse(c.body ?? "{}"))).toEqual([
      { url: "https://example.com/wiki" },
    ]);
    await page.close();
  });
});
