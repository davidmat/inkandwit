/**
 * Captures the corpus pages listed in corpus/capture.txt that have no source.html yet
 * (docs/test-corpus.md, "Adding a page"). Each page is loaded in Chromium, scrolled to the end so
 * lazy content renders, and its rendered DOM is serialised with open shadow roots as declarative
 * templates, as the extension saves pages (decisions 94 and 115). Pages that fail to load or show
 * a block page are skipped and reported. expected.md is still written by hand afterwards.
 * A line that ends in `server` is fetched as the app fetches a saved link: the site's own HTML,
 * before any script has run (decision 1879).
 *
 *   node scripts/capture-corpus.ts [slug ...]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { allowNavigation, checkAddress, checkSlug, fetchPublic } from "./capture-rules.ts";

const CORPUS = new URL("../corpus/", import.meta.url).pathname;
const BLOCKED =
  /just a moment|access denied|attention required|are you a robot|verify you are human|captcha/i;

export interface CaptureEntry {
  slug: string;
  category: string;
  url: string;
  method: "client" | "server";
}

/** What the app calls itself when it reads a saved link (`apps/api/src/page-fetch.ts`). */
const USER_AGENT = "Mozilla/5.0 (compatible; LibraryBot/1.0)";

export function parseCaptureList(text: string): CaptureEntry[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const [slug, category, url, method = "client"] = line.split(/\s+/);
      if (!slug || !category || !url || (method !== "client" && method !== "server"))
        throw new Error(`bad capture line: ${line}`);
      return { slug: checkSlug(slug), category, url: checkAddress(url).href, method };
    });
}

/**
 * Removes per-visit tokens that GitHub embeds even in signed-out pages, so captures pass the
 * corpus check for session data. Keys are renamed rather than dropped to keep embedded JSON valid.
 */
export function scrub(html: string): string {
  return html
    .replace(/"csrf_tokens":\{(?:"[^"]*":\{(?:"[^"]*":"[^"]*",?)*\},?)*\}/g, '"scrubbedCsrf":{}')
    .replace(/"uploadToken":"[^"]*"/g, '"scrubbedUpload":""')
    .replace(/<input[^>]*\sname="authenticity_token"[^>]*>/g, "")
    .replace(/<meta name="user-login"[^>]*>\s*/g, "");
}

async function serialise(page: Page): Promise<string> {
  return page.evaluate(() => {
    const roots: ShadowRoot[] = [];
    const walk = (root: ParentNode) => {
      for (const el of Array.from(root.querySelectorAll("*")))
        if (el.shadowRoot) {
          roots.push(el.shadowRoot);
          walk(el.shadowRoot);
        }
    };
    walk(document);
    const html = document.documentElement;
    const attributes = Array.from(html.attributes)
      .map((a) => ` ${a.name}="${a.value.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`)
      .join("");
    return `<!DOCTYPE html>\n<html${attributes}>${html.getHTML({ serializableShadowRoots: true, shadowRoots: roots })}</html>`;
  });
}

/** The page as its site sends it, with no browser. */
async function fetchPage(url: string): Promise<string> {
  const response = await fetchPublic(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "text/html,*/*" },
    signal: AbortSignal.timeout(45_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const html = await response.text();
  const title = /<title[^>]*>([^<]*)/i.exec(html)?.[1] ?? "";
  if (BLOCKED.test(title)) throw new Error(`block page: ${title}`);
  return html;
}

/** The page as a browser has it once its scripts have run. */
async function renderPage(page: Page, url: string): Promise<string> {
  const response = await page.goto(url, { waitUntil: "load", timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  if (!response || response.status() >= 400)
    throw new Error(`HTTP ${response?.status() ?? "no response"}`);
  if (BLOCKED.test(await page.title())) throw new Error(`block page: ${await page.title()}`);
  await scrollThrough(page);
  await page.waitForTimeout(500);
  return serialise(page);
}

async function scrollThrough(page: Page) {
  await page.evaluate(async () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 60; i++) {
      const root = document.scrollingElement ?? document.documentElement;
      if (window.innerHeight + window.scrollY >= root.scrollHeight - 2) break;
      window.scrollBy(0, window.innerHeight);
      await wait(150);
    }
    window.scrollTo(0, 0);
  });
}

async function main() {
  const only = new Set(process.argv.slice(2));
  const entries = parseCaptureList(readFileSync(join(CORPUS, "capture.txt"), "utf8")).filter(
    (e) =>
      (only.size ? only.has(e.slug) : true) && !existsSync(join(CORPUS, e.slug, "source.html")),
  );
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    locale: "en-GB",
  });
  // Redirects are followed by the browser, so every page it is sent to is checked too (#253).
  await context.route("**/*", async (route) => {
    const request = route.request();
    if (!request.isNavigationRequest()) return route.continue();
    if (await allowNavigation(request.url())) await route.continue();
    else await route.abort("blockedbyclient");
  });
  const failed: string[] = [];
  for (const entry of entries) {
    const page = await context.newPage();
    try {
      const html =
        entry.method === "server" ? await fetchPage(entry.url) : await renderPage(page, entry.url);
      const dir = join(CORPUS, entry.slug);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "source.html"), scrub(html));
      const meta = {
        url: entry.url,
        capturedAt: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
        captureMethod: entry.method,
        category: entry.category,
        capturedWith:
          entry.method === "server"
            ? `fetch (Node, GitHub Actions) as "${USER_AGENT}", the site's own HTML`
            : "Chromium (Playwright, headless, GitHub Actions), rendered DOM serialised after load and a scroll to the end, open shadow roots as declarative templates",
      };
      writeFileSync(join(dir, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
      console.log(`captured ${entry.slug} (${Math.round(html.length / 1024)} KB)`);
    } catch (error) {
      failed.push(`${entry.slug}: ${(error as Error).message.split("\n")[0]}`);
      console.log(`skipped ${entry.slug}: ${(error as Error).message.split("\n")[0]}`);
    } finally {
      await page.close();
    }
  }
  await browser.close();
  console.log(`\n${entries.length - failed.length} captured, ${failed.length} skipped`);
  if (process.env.GITHUB_STEP_SUMMARY)
    writeFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### Corpus capture\n\n${entries.length - failed.length} captured, ${failed.length} skipped\n\n${failed.map((f) => `- ${f}`).join("\n")}\n`,
      { flag: "a" },
    );
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
