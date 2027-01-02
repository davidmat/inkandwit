/**
 * Runs the built extension in headless Chromium (Playwright's "chromium" channel, which loads
 * extensions without a display) against the fake API and pages served from fixtures.
 */
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { type BrowserContext, chromium, type Page, type Worker } from "playwright";
import { buildExtension } from "../build.ts";
import { FakeApi } from "./fake-api.ts";

const here = fileURLToPath(new URL(".", import.meta.url));

export const fixture = (name: string) => readFile(join(here, "fixtures", name), "utf8");
export const extractorFixture = (name: string) =>
  readFile(join(here, "../../../packages/extractor/test/fixtures", name), "utf8");

/** The extension origin the API accepts (apps/api/wrangler.jsonc, EXTENSION_ORIGINS). */
export async function configuredExtensionOrigin(): Promise<string> {
  const config = await readFile(join(here, "../../api/wrangler.jsonc"), "utf8");
  const origin = config.match(/"EXTENSION_ORIGINS":\s*"([^",]+)/)?.[1];
  if (!origin) throw new Error("EXTENSION_ORIGINS is missing from wrangler.jsonc");
  return origin;
}

export interface Session {
  api: FakeApi;
  context: BrowserContext;
  worker: Worker;
  close(): Promise<void>;
}

/**
 * `deviceScaleFactor` is for the store screenshots (store/assets.ts). `everySite`, on unless a test
 * turns it off, builds with every site and the content script on every page, because a test
 * cannot click the toolbar button to grant activeTab (decision 506). `apiSite`, for a build without
 * every site, lets the extension script the pages the fake API serves: its origin stands in for
 * the tab that `activeTab` grants. Without either, the build names no site, as the store's.
 */
export async function launch(
  options: {
    deviceScaleFactor?: number;
    everySite?: boolean;
    apiSite?: boolean;
    /** The language of the browser itself, such as `pt-BR`. */
    language?: string;
  } = {},
): Promise<Session> {
  const api = new FakeApi();
  const apiUrl = await api.start();
  const outdir = await mkdtemp(join(tmpdir(), "library-extension-"));
  await buildExtension({
    apiUrl,
    webUrl: "https://library.test",
    outdir,
    everySite: options.everySite ?? true,
    openShadow: true,
    ...(options.apiSite ? { sites: [`${apiUrl}/*`] } : {}),
  });

  const harness = await build({
    entryPoints: [join(here, "reader-harness.ts")],
    bundle: true,
    format: "esm",
    target: "chrome125",
    write: false,
  });
  api.files.set("/reader.js", {
    type: "text/javascript",
    body: harness.outputFiles[0]?.text ?? "",
  });
  api.files.set("/reader", {
    type: "text/html",
    body: '<!DOCTYPE html><html><body><main id="reader"></main><script type="module" src="/reader.js"></script></body></html>',
  });

  const context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    ...(options.deviceScaleFactor ? { deviceScaleFactor: options.deviceScaleFactor } : {}),
    ...(process.env.PLAYWRIGHT_CHROMIUM_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
      : {}),
    args: [
      `--disable-extensions-except=${outdir}`,
      `--load-extension=${outdir}`,
      ...(options.language ? [`--lang=${options.language}`] : []),
    ],
    // On Linux the browser's language is the system's, whatever its argument says.
    ...(options.language ? { env: { ...process.env, LANGUAGE: options.language } } : {}),
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  // A fresh install opens its connect page. Waited for, or it comes to the front of a page a test
  // has opened meanwhile, and Chrome draws and scrolls a page behind another only now and then.
  const connectPage = (page: Page) => page.url().endsWith("/connect.html");
  if (!context.pages().some(connectPage))
    await context.waitForEvent("page", { predicate: connectPage });
  return {
    api,
    context,
    worker,
    async close() {
      await context.close();
      await api.stop();
    },
  };
}

/** Serves a page for a URL from a fixture (the extension's content script runs on it as usual). */
export async function serve(
  context: BrowserContext,
  url: string,
  html: string | ((cookie: string) => Promise<string>),
): Promise<void> {
  await context.route(url, async (route) =>
    route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: typeof html === "string" ? html : await html(route.request().headers().cookie ?? ""),
    }),
  );
}

/** Clicks the toolbar button for a page: runs the same code as the click handler. */
export async function clickSave(session: Session, page: Page): Promise<string | null> {
  return session.worker.evaluate(async (url) => {
    const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === url);
    const library = (
      globalThis as unknown as { library: { saveTab(tab: unknown): Promise<string | null> } }
    ).library;
    return library.saveTab(tab);
  }, page.url());
}

/** Text of every highlight drawn on the live page. */
export function drawnHighlights(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const drawn = CSS.highlights.get("library-highlight");
    return drawn ? [...drawn].map((range) => (range as Range).toString()) : [];
  });
}

/** Text without whitespace: rendered marks and the text model space blocks differently. */
export const squash = (text: string) => text.replace(/\s+/g, "");
