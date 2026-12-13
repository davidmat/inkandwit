/**
 * Post-deploy check, run by the deploy job for each environment:
 * 1. the API's /health reports the expected commit;
 * 2. the web app's page carries the same commit in its library-commit meta tag;
 * 3. in a real browser, the web app loads and renders the API's commit, which proves the
 *    JavaScript loads and the browser can call the API (CORS included);
 * 4. the MCP Worker's and the model test bench's /health report the expected commit too;
 * 5. the landing page carries the commit in its library-commit meta tag, like the web app, and
 *    sends noindex on staging only.
 * Retries for up to six minutes while new custom domains and certificates come up: the first
 * production deploy saw TLS fail for about two minutes while its certificate was issued.
 * Usage: node scripts/check-deploy.ts <api-url> <web-url> <commit> [mcp-url] [bench-url] [site-url]
 */
import { chromium } from "playwright";

export async function check(
  apiUrl: string,
  webUrl: string,
  commit: string,
  fetchImpl = fetch,
  mcpUrl?: string,
  benchUrl?: string,
  siteUrl?: string,
) {
  for (const [name, url] of [
    ["API", apiUrl],
    ["MCP Worker", mcpUrl],
    ["Model test bench", benchUrl],
  ] as const) {
    if (!url) continue;
    const health = (await (await fetchImpl(new URL("/health", url))).json()) as {
      commit?: string;
    };
    if (health.commit !== commit) {
      throw new Error(`${name} reports commit ${health.commit}, expected ${commit}`);
    }
  }
  const page = await fetchImpl(webUrl);
  if (!page.ok) throw new Error(`Web app returned ${page.status}`);
  const html = await page.text();
  const served = html.match(/<meta name="library-commit" content="([^"]*)"/)?.[1];
  if (served !== commit) throw new Error(`Web app serves commit ${served}, expected ${commit}`);
  if (siteUrl) {
    const landing = await fetchImpl(siteUrl);
    if (!landing.ok) throw new Error(`Landing page returned ${landing.status}`);
    const stamped = (await landing.text()).match(
      /<meta name="library-commit" content="([^"]*)"/,
    )?.[1];
    if (stamped !== commit)
      throw new Error(`Landing page serves commit ${stamped}, expected ${commit}`);
    // Staging's copy is kept out of search engines by a host rule in apps/site/public/_headers
    // (decision 591); production's must not be.
    const staging = new URL(siteUrl).hostname.startsWith("stage.");
    const robots = landing.headers.get("x-robots-tag") ?? "";
    if (staging !== robots.includes("noindex"))
      throw new Error(`Landing page sends X-Robots-Tag "${robots}" on ${siteUrl}`);
  }
}

/**
 * Loads the web app in Chromium and waits until it marks its root element with the API's commit
 * (`data-api-commit`, decision 600): the served app reaches the new API.
 */
export async function checkInBrowser(webUrl: string, commit: string) {
  const browser = await chromium.launch(
    process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
  );
  try {
    const page = await browser.newPage();
    await page.goto(webUrl);
    await page
      .locator(`html[data-api-commit="${commit}"]`)
      .waitFor({ state: "attached", timeout: 15_000 })
      .catch(async () => {
        const seen = await page.locator("html").getAttribute("data-api-commit");
        throw new Error(`Web app reached API commit "${seen}", expected ${commit}`);
      });
  } finally {
    await browser.close();
  }
}

export const ATTEMPTS = 36;
export const RETRY_DELAY_MS = 10_000;

async function main() {
  const [apiUrl, webUrl, commit, mcpUrl, benchUrl, siteUrl] = process.argv.slice(2);
  if (!apiUrl || !webUrl || !commit)
    throw new Error(
      "Usage: check-deploy.ts <api-url> <web-url> <commit> [mcp-url] [bench-url] [site-url]",
    );
  for (let attempt = 1; ; attempt++) {
    try {
      await check(apiUrl, webUrl, commit, fetch, mcpUrl, benchUrl, siteUrl);
      await checkInBrowser(webUrl, commit);
      console.log(
        `API, web app, MCP Worker, bench and landing page at ${commit}; the web app reaches the API at that commit`,
      );
      return;
    } catch (error) {
      if (attempt >= ATTEMPTS) throw error;
      console.log(
        `Attempt ${attempt} of ${ATTEMPTS}: ${(error as Error).message}; retrying in 10 s`,
      );
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    }
  }
}

if (import.meta.main) {
  await main();
}
