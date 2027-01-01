/**
 * The portal laid out as deployed, for the tests that open it in Chromium (`node/*.test.ts`).
 *
 * The portal's app runs in this process at `admin.test.localhost`, with the stand-in
 * `AdminService` and the cookies it sets when deployed (`__Host-`, Secure). A second listener is
 * two things to the browser: at `members.test.localhost` the app and the API, another origin on
 * the portal's own site, whose requests carry the portal's cookie; and at `127.0.0.1` a site that
 * has nothing to do with it. Both serve the API's `/admin-sign-in` and a page with a form and a
 * link aimed at the portal.
 *
 * `usePortal()` starts it for a test file, with a new stand-in and a new browser context for each
 * test; what it exports is read when it is used, since each test has its own.
 */
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { type Browser, type BrowserContext, chromium } from "playwright";
import { afterAll, beforeAll, beforeEach } from "vitest";
import { app } from "../../src/index";
import { Library } from "../library";

const ASSETS = fileURLToPath(new URL("../../dist/assets", import.meta.url));
/** What the deployed Worker serves as files, before any request reaches its code. */
const FILES: Record<string, string> = {
  "/admin.css": "text/css",
  "/favicon.svg": "image/svg+xml",
  "/favicon.ico": "image/x-icon",
  "/fonts/bricolage-grotesque-latin-opsz-normal.woff2": "font/woff2",
};

export let library: Library;
let portal: Server;
let elsewhere: Server;
export let PORTAL = "";
/** Another origin on the portal's site, as the web app and the API are. */
export let APP = "";
/** Another site altogether. */
export let ELSEWHERE = "";
/** The `Cookie` header of the last form posted to the portal. */
export let postedWith = "";
export let browser: Browser;
export let context: BrowserContext;

const listen = (server: Server, host: string) =>
  new Promise<number>((resolve) =>
    server.listen(0, host, () => resolve((server.address() as AddressInfo).port)),
  );

async function body(request: IncomingMessage): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

/** Answers from the portal's app, with its files from disk as the deployed Worker's assets. */
async function servePortal(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url ?? "/", PORTAL);
  const type = FILES[url.pathname];
  if (type) {
    response.writeHead(200, { "Content-Type": type });
    response.end(await readFile(`${ASSETS}${url.pathname}`));
    return;
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers))
    if (typeof value === "string") headers.set(name, value);
  const sent = await body(request);
  if (request.method === "POST") postedWith = request.headers.cookie ?? "";
  const answer = await app.fetch(
    new Request(url, { method: request.method ?? "GET", headers, ...(sent ? { body: sent } : {}) }),
    {
      ENVIRONMENT: "staging",
      COMMIT: "test",
      ADMIN_ORIGIN: PORTAL,
      API_ORIGIN: APP,
      WEB_ORIGIN: APP,
      BENCH_ORIGIN: APP,
      LIBRARY: library,
    } as unknown as Env,
  );
  const out: Record<string, string | string[]> = {};
  answer.headers.forEach((value, name) => {
    if (name !== "set-cookie") out[name] = value;
  });
  const cookies = answer.headers.getSetCookie();
  if (cookies.length) out["set-cookie"] = cookies;
  response.writeHead(answer.status, out);
  response.end(Buffer.from(await answer.arrayBuffer()));
}

/** Not the portal: the API's hand-off, and a page whose form and link aim at the portal. */
function serveElsewhere(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url ?? "/", APP);
  if (url.pathname === "/admin-sign-in") {
    const state = url.searchParams.get("state") ?? "";
    const to = new URL("/auth", PORTAL);
    to.searchParams.set("ticket", library.ticket(state));
    to.searchParams.set("state", state);
    response.writeHead(302, { Location: to.href });
    response.end();
    return;
  }
  response.writeHead(200, { "Content-Type": "text/html" });
  response.end(`<!doctype html><title>Elsewhere</title>
    <form method="post" action="${PORTAL}/invites">
      <input name="email" value="planted@example.test"><input name="note" value="planted">
      <button>Win a prize</button>
    </form>
    <a href="${PORTAL}/members">A link to the portal</a>`);
}

export function usePortal() {
  beforeAll(async () => {
    portal = createServer((request, response) => void servePortal(request, response));
    elsewhere = createServer(serveElsewhere);
    // Chromium answers every name under .localhost with this machine, and counts it as secure.
    PORTAL = `http://admin.test.localhost:${await listen(portal, "127.0.0.1")}`;
    const port = await listen(elsewhere, "127.0.0.1");
    APP = `http://members.test.localhost:${port}`;
    ELSEWHERE = `http://127.0.0.1:${port}`;
    browser = await chromium.launch(
      process.env.PLAYWRIGHT_CHROMIUM_PATH
        ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
        : {},
    );
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    portal?.close();
    elsewhere?.close();
  });

  beforeEach(async () => {
    library = new Library();
    postedWith = "";
    await context?.close();
    context = await browser.newContext();
  });
}

/** A new browser context in place of the test's own, as one in the dark theme. */
export async function newContext(options: Parameters<Browser["newContext"]>[0]) {
  await context.close();
  context = await browser.newContext(options);
}

export const called = (name: string) => library.calls.filter((call) => call[0] === name);

/** Opens the portal as an admin would: its address, and the sign-in that follows by itself. */
export async function open() {
  const page = await context.newPage();
  await page.goto(PORTAL);
  await page.getByRole("heading", { level: 1, name: "Overview" }).waitFor();
  return page;
}
