// @vitest-environment node
/**
 * The service worker in Chromium (epic #131, part 2; decision 524). The app is built three
 * times (two versions and one with the service worker off) and served from a local server that
 * can switch between them, as a deploy does; the API is a stand-in on another port.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "playwright";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SCREENS, startHarness } from "../screens/harness.ts";
import { OFFLINE_MESSAGE } from "../src/offline-rules.ts";
import { HAND_OVER_MS } from "../src/service-worker.ts";
import { keptAhead, LARGE, serviceWorkerPlugin } from "../sw-plugin.ts";

vi.setConfig({ testTimeout: 60_000 });

const root = fileURLToPath(new URL("..", import.meta.url));
const dirs: Record<"a" | "b" | "c" | "off", string> = { a: "", b: "", c: "", off: "" };
let served: keyof typeof dirs = "a";
/** Requests for `/held.svg`, left unanswered until a test lets them go (a slow picture). */
const held: import("node:http").ServerResponse[] = [];
let web: Server;
let api: Server;
let origin = "";
let browser: Browser;

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

/** What was asked of the web server, in order. */
const asked: string[] = [];

/**
 * Serves the chosen build as Workers static assets do for a single-page app: a file, else the
 * app's page with 200 for any other path, a name under /assets/ that is gone among them (#949).
 */
function serveWeb(): Server {
  return createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? "/", "http://x").pathname);
    asked.push(path);
    if (path === "/held.svg") return void held.push(response);
    const dir = dirs[served];
    let file = normalize(join(dir, path === "/" ? "index.html" : path));
    const exists = file.startsWith(dir) && statSync(file, { throwIfNoEntry: false })?.isFile();
    if (!exists) {
      file = join(dir, "index.html");
    }
    response.writeHead(200, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      "cache-control": "max-age=0, must-revalidate",
    });
    response.end(readFileSync(file));
  });
}

/** The API, enough for the shell: a signed-in account; everything else is missing. */
function serveApi(): Server {
  return createServer((request, response) => {
    const headers = {
      "access-control-allow-origin": origin,
      "access-control-allow-credentials": "true",
      "access-control-allow-headers": "content-type",
      "content-type": "application/json",
    };
    if (request.method === "OPTIONS") return void response.writeHead(204, headers).end();
    if (request.url === "/me") {
      return void response.writeHead(200, headers).end('{"id":"u1","name":"Dana","admin":false}');
    }
    response.writeHead(404, headers).end('{"error":"not here"}');
  });
}

const listen = (server: Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
  );

async function buildApp(commit: string, apiUrl: string, sw?: "off") {
  const dir = mkdtempSync(join(tmpdir(), "library-sw-"));
  const keep = { ...process.env };
  // Vitest sets NODE_ENV to "test"; a deploy builds for production, where the app registers.
  process.env.NODE_ENV = "production";
  process.env.VITE_COMMIT = commit;
  process.env.VITE_API_URL = apiUrl;
  if (sw) process.env.VITE_SERVICE_WORKER = sw;
  else delete process.env.VITE_SERVICE_WORKER;
  try {
    await build({
      root,
      configFile: join(root, "vite.config.ts"),
      logLevel: "error",
      build: { outDir: dir, emptyOutDir: true },
    });
  } finally {
    for (const key of ["NODE_ENV", "VITE_COMMIT", "VITE_API_URL", "VITE_SERVICE_WORKER"]) {
      if (keep[key] === undefined) delete process.env[key];
      else process.env[key] = keep[key];
    }
  }
  return dir;
}

beforeAll(async () => {
  web = serveWeb();
  api = serveApi();
  const webPort = await listen(web);
  const apiPort = await listen(api);
  // localhost is a secure context, so the service worker registers over plain HTTP.
  origin = `http://localhost:${webPort}`;
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  dirs.a = await buildApp("aaaaaaa", apiUrl);
  dirs.b = await buildApp("bbbbbbb", apiUrl);
  dirs.c = await buildApp("ddddddd", apiUrl);
  dirs.off = await buildApp("ccccccc", apiUrl, "off");
  browser = await chromium.launch(
    process.env.PLAYWRIGHT_CHROMIUM_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
      : {},
  );
}, 180_000);

afterAll(async () => {
  for (const response of held.splice(0)) response.end();
  await browser?.close();
  web?.close();
  api?.close();
  for (const dir of Object.values(dirs)) if (dir) rmSync(dir, { recursive: true, force: true });
});

const commitOf = (page: Page) =>
  page.getAttribute('meta[name="library-commit"]', "content").then((c) => c ?? "");

/** Opens the app on version A and waits until the service worker controls it. */
async function visit(path = "/") {
  served = "a";
  const context = await browser.newContext();
  // Tests run offline: pictures on the demo data's other sites are refused at once. Left to the
  // network they can hang, and the old version, still fetching one, holds a new one back.
  await context.route(/^https?:\/\/(?!localhost[:/]|127\.0\.0\.1[:/])/, (route) => route.abort());
  const page = await context.newPage();
  if (process.env.SW_DEBUG) page.on("console", (m) => console.log(m.text()));
  await page.goto(`${origin}${path}`);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await page.getByText("Dana").first().waitFor();
  return { context, page };
}

/** Resolves once a new version has installed and waits. */
async function waiting(page: Page) {
  for (let i = 0; i < 300; i++) {
    const state = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return registration?.waiting?.state;
    });
    if (state === "installed") return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("no new version waits");
}

describe("the service worker", () => {
  it("lets the built app reload with the network off and show the shell", async () => {
    const { context, page } = await visit();
    await context.setOffline(true);
    await page.reload();
    expect(await commitOf(page)).toBe("aaaaaaa");
    // The app itself ran: without the API it says so in its own words, not the browser's, and
    // in one sentence (decision 906).
    await page.getByText(OFFLINE_MESSAGE).waitFor();
    // A screen it has never opened is answered with the kept app too.
    await page.goto(`${origin}/encyclopedia`);
    expect(await commitOf(page)).toBe("aaaaaaa");
    await context.close();
  });

  it("brings a new version found mid-use at the next move to another screen, with nothing shown (decision 602)", async () => {
    const { context, page } = await visit();
    // The app has started and the screen is open, even untouched: a new version found now waits
    // (decision 601).
    await page.waitForFunction(() => "appStarted" in document.documentElement.dataset);
    served = "b";
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.update()));
    await waiting(page);
    // Nothing swapped the open screen, and nothing is shown.
    expect(await commitOf(page)).toBe("aaaaaaa");
    expect(
      await page
        .getByRole("status")
        .filter({ hasText: /version/i })
        .count(),
    ).toBe(0);

    // The owner moves to another screen: it loads from the new version.
    await page.getByRole("link", { name: "Encyclopedia" }).first().click();
    await page.waitForFunction(
      () =>
        document.querySelector('meta[name="library-commit"]')?.getAttribute("content") ===
        "bbbbbbb",
      undefined,
      { timeout: 30_000 },
    );
    expect(new URL(page.url()).pathname).toBe("/encyclopedia");
    await page.getByRole("heading", { name: "Encyclopedia", level: 1 }).waitFor();
    await context.close();
  });

  it("loads the screen anyway when something slow holds the hand-over, and takes over after", async () => {
    const { context, page } = await visit();
    await page.keyboard.press("Shift");
    served = "b";
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.update()));
    await waiting(page);
    // A picture the old version is still fetching holds the new one back.
    await page.evaluate(() => void fetch("/held.svg").catch(() => {}));
    await expect.poll(() => held.length).toBe(1);
    await page.getByRole("link", { name: "Encyclopedia" }).first().click();
    // The click went where it was asked, and the screen shows within the start's wait for the
    // hand-over, though the old version still answered it (decision 750).
    await page.waitForURL(/\/encyclopedia$/, { timeout: HAND_OVER_MS + 5_000 });
    await page.getByRole("heading", { name: "Encyclopedia", level: 1 }).waitFor();
    for (const response of held.splice(0)) response.writeHead(200).end("<svg/>");
    // Once let go, the new version takes over as that page started untouched.
    await page.waitForFunction(
      () =>
        document.querySelector('meta[name="library-commit"]')?.getAttribute("content") ===
        "bbbbbbb",
      undefined,
      { timeout: 30_000 },
    );
    expect(new URL(page.url()).pathname).toBe("/encyclopedia");
    await context.close();
  });

  it("takes over at the next load when a new version waits, with no notice (decision 601)", async () => {
    const { context, page } = await visit();
    await page.keyboard.press("Shift");
    served = "b";
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.update()));
    await waiting(page);
    // The owner reloads the page: a browser reload alone used to keep the old version for ever.
    await page.reload();
    await page.waitForFunction(
      () =>
        document.querySelector('meta[name="library-commit"]')?.getAttribute("content") ===
        "bbbbbbb",
      undefined,
      { timeout: 30_000 },
    );
    await page.getByText("Dana").first().waitFor();
    await context.close();
  });

  it("brings a version deployed since the last visit as the app opens, untouched (decision 601)", async () => {
    const { context, page } = await visit();
    // A deploy happened while the app was closed; the owner opens it and does nothing.
    served = "b";
    await page.reload();
    await page.waitForFunction(
      () =>
        document.querySelector('meta[name="library-commit"]')?.getAttribute("content") ===
        "bbbbbbb",
      undefined,
      { timeout: 30_000 },
    );
    await page.getByText("Dana").first().waitFor();
    await context.close();
  });

  it("leaves a window opened with a file on its version, as a reload would lose the file", async () => {
    const { context, page } = await visit();
    served = "b";
    // "Open with" opens the app at the file handler's address; the file comes once, by the
    // launch queue.
    await page.goto(`${origin}/share?open=file`);
    await page.waitForFunction(() => "appStarted" in document.documentElement.dataset);
    expect(await commitOf(page)).toBe("aaaaaaa");
    await waiting(page);
    expect(await commitOf(page)).toBe("aaaaaaa");
    await context.close();
  });

  it("never swaps a screen in use, even at a later check (decision 601)", async () => {
    const { context, page } = await visit();
    await page.keyboard.press("Shift");
    served = "b";
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.update()));
    await waiting(page);
    // The app comes to the front again, which checks for a new version once more.
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    // A check done after that one ends with the new version still waiting, not taking over.
    expect(
      await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        await registration?.update();
        await new Promise((resolve) => setTimeout(resolve, 0));
        return registration?.waiting?.state;
      }),
    ).toBe("installed");
    expect(await commitOf(page)).toBe("aaaaaaa");
    await context.close();
  });

  it("brings a waiting version to a window opened after it, and leaves the open one (decision 601)", async () => {
    const { context, page } = await visit();
    await page.keyboard.press("Shift");
    served = "b";
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.update()));
    await waiting(page);
    const second = await context.newPage();
    await second.goto(origin);
    await second.waitForFunction(
      () =>
        document.querySelector('meta[name="library-commit"]')?.getAttribute("content") ===
        "bbbbbbb",
      undefined,
      { timeout: 30_000 },
    );
    expect(await commitOf(page)).toBe("aaaaaaa");
    await context.close();
  });

  it("lets an app opened before a new build open a screen it had not loaded", async () => {
    const { context, page } = await visit();
    // The deploy replaced every file: version A's screens are gone from the server.
    served = "b";
    await page.getByRole("link", { name: "Encyclopedia" }).first().click();
    await page.getByRole("heading", { name: "Encyclopedia", level: 1 }).waitFor();
    expect(await commitOf(page)).toBe("aaaaaaa");
    await context.close();
  });

  it("still opens every screen in a window two versions behind, which loads the new one (#949)", async () => {
    const { context, page } = await visit();
    await page.waitForFunction(() => "appStarted" in document.documentElement.dataset);
    await page.keyboard.press("Shift");
    const isOn = (other: Page, commit: string) =>
      other.waitForFunction(
        (c) => document.querySelector('meta[name="library-commit"]')?.getAttribute("content") === c,
        commit,
        { timeout: 30_000 },
      );
    // Two deploys, each let in by a window of its own.
    for (const [build, commit] of [
      ["b", "bbbbbbb"],
      ["c", "ddddddd"],
    ] as const) {
      served = build;
      const other = await context.newPage();
      await other.goto(origin);
      await isOn(other, commit);
      await other.getByText("Dana").first().waitFor();
      await other.close();
    }
    // The window in use was left alone, and its version's files are gone from the device.
    expect(await commitOf(page)).toBe("aaaaaaa");
    const link = page.getByRole("link", { name: "Encyclopedia" }).first();
    // Pointing at a link asks for the screen's code ahead, by a name that is gone.
    await link.hover();
    await page.waitForTimeout(500);
    await link.click();
    await isOn(page, "ddddddd");
    await page.getByRole("heading", { name: "Encyclopedia", level: 1 }).waitFor();
    // The app's page was never kept as if it were one of its files.
    expect(
      await page.evaluate(async () => {
        const wrong: string[] = [];
        for (const key of await caches.keys())
          for (const request of await (await caches.open(key)).keys()) {
            const kept = await (await caches.open(key)).match(request);
            if (
              new URL(request.url).pathname.startsWith("/assets/") &&
              kept?.headers.get("content-type")?.includes("html")
            )
              wrong.push(request.url);
          }
        return wrong;
      }),
    ).toEqual([]);
    await context.close();
  });

  it("asks a new version only for the files whose names are new (#952)", async () => {
    const { context, page } = await visit();
    await page.waitForFunction(() => "appStarted" in document.documentElement.dataset);
    served = "b";
    asked.length = 0;
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.update()));
    await waiting(page);
    const again = asked.filter(
      (path) => path.startsWith("/assets/") && existsSync(join(dirs.a, path)),
    );
    expect(again).toEqual([]);
    await context.close();
  });

  it("keeps the libraries of others in files whose names the app's own do not change (#952)", () => {
    const vendors = (dir: string) =>
      readdirSync(join(dir, "assets"))
        .filter((file) => /^(framework|katex|highlight)-.+\.js$/.test(file))
        .sort();
    // Every build here has another commit written into the app's own files.
    expect(vendors(dirs.a)).toHaveLength(3);
    expect(vendors(dirs.b)).toEqual(vendors(dirs.a));
    expect(vendors(dirs.c)).toEqual(vendors(dirs.a));
  });

  it("removes itself and its caches when a build turns it off", async () => {
    const { context, page } = await visit();
    expect(await page.evaluate(() => caches.keys())).not.toEqual([]);
    served = "off";
    await page.reload();
    // The app asks for a new service worker a moment after it starts; the one built "off"
    // deletes the caches and unregisters.
    await expect
      .poll(
        () =>
          page.evaluate(async () => [
            (await navigator.serviceWorker.getRegistrations()).length,
            (await caches.keys()).length,
          ]),
        { timeout: 20_000, interval: 250 },
      )
      .toEqual([0, 0]);
    await page.reload();
    expect(await commitOf(page)).toBe("ccccccc");
    expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull();
    await context.close();
  });
});

describe("where there is no service worker", () => {
  it("is built only by vite build", () => {
    expect(serviceWorkerPlugin().apply).toBe("build");
  });

  it("keeps ahead every build file but the large, the unused fonts and the screenshots", () => {
    expect(keptAhead("/assets/index-abc.js", 1000)).toBe(true);
    expect(keptAhead("/", 1000)).toBe(true);
    expect(keptAhead("/assets/pdf.worker.min-abc.mjs", LARGE + 1)).toBe(false);
    expect(keptAhead("/assets/KaTeX_Main-Regular.woff", 1000)).toBe(false);
    expect(keptAhead("/assets/KaTeX_Main-Regular.ttf", 1000)).toBe(false);
    expect(keptAhead("/assets/KaTeX_Main-Regular.woff2", 1000)).toBe(true);
    expect(keptAhead("/screenshots/desktop.png", 1000)).toBe(false);
    expect(keptAhead("/wrangler.json", 10)).toBe(false);
    // The entry the app opens with is kept whatever its size.
    expect(keptAhead("/assets/index-abc.js", LARGE + 1, true)).toBe(true);
    expect(keptAhead("/assets/index-abc.js", LARGE + 1)).toBe(false);
  });

  it("is not registered in the screens harness (vite dev)", async () => {
    const harness = await startHarness(5194);
    try {
      const library = SCREENS.find((s) => s.name === "library-reading");
      if (!library) throw new Error("no library screen");
      const page = await harness.open(library, "desktop", "light", "ready");
      expect(await page.evaluate(() => navigator.serviceWorker.getRegistrations())).toEqual([]);
      expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull();
      await page.close();
    } finally {
      await harness.close();
    }
  });
});
