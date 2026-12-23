/**
 * Post-deploy check, run by the deploy job for each environment:
 * 1. the API's /health reports the expected commit;
 * 2. the web app's page carries the same commit in its library-commit meta tag;
 * 3. in a real browser, the web app loads and renders the API's commit, which proves the
 *    JavaScript loads and the browser can call the API (CORS included);
 * 4. the MCP Worker's, the model test bench's, the feeds Worker's and the keeper's /health report the expected commit too;
 * 5. the landing page carries the commit in its library-commit meta tag, like the web app, and
 *    sends noindex on staging only;
 * 6. the admin portal's /health reports the commit, and its door is shut: a visitor with no
 *    session is sent to sign in and shown nothing, a form posted from elsewhere is refused, and
 *    the answers forbid scripts and framing (decision 762).
 * Retries for up to six minutes while new custom domains and certificates come up: the first
 * production deploy saw TLS fail for about two minutes while its certificate was issued.
 * Usage: node scripts/check-deploy.ts <api-url> <web-url> <commit> [mcp-url] [bench-url] [site-url] [admin-url] [feeds-url] [keeper-url]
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
  adminUrl?: string,
  feedsUrl?: string,
  keeperUrl?: string,
) {
  for (const [name, url] of [
    ["API", apiUrl],
    ["MCP Worker", mcpUrl],
    ["Model test bench", benchUrl],
    ["Admin portal", adminUrl],
    ["Feeds Worker", feedsUrl],
    ["Keeper", keeperUrl],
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
    const cover = await landing.text();
    const stamped = cover.match(/<meta name="library-commit" content="([^"]*)"/)?.[1];
    if (stamped !== commit)
      throw new Error(`Landing page serves commit ${stamped}, expected ${commit}`);
    // The request slip posts to this environment's API (decision 810), and the page's own policy
    // lets a browser post there: a page built for the other environment, or a policy that names
    // another host, would have every request for an invitation go nowhere.
    const action = cover.match(/<form\b[^>]*\baction="([^"]*)"/)?.[1];
    const slip = new URL("/invite-requests", apiUrl).toString();
    if (action !== slip)
      throw new Error(`Landing page's form posts to ${action}, expected ${slip}`);
    const policy = landing.headers.get("content-security-policy") ?? "";
    const allowed = policy.match(/form-action ([^;]*)/)?.[1]?.split(" ") ?? [];
    if (!allowed.includes(new URL(apiUrl).origin))
      throw new Error(`Landing page's policy lets no form post to ${new URL(apiUrl).origin}`);
    // Staging's copy is kept out of search engines by a host rule in apps/site/public/_headers
    // (decision 591); production's must not be.
    const staging = new URL(siteUrl).hostname.startsWith("stage.");
    const robots = landing.headers.get("x-robots-tag") ?? "";
    if (staging !== robots.includes("noindex"))
      throw new Error(`Landing page sends X-Robots-Tag "${robots}" on ${siteUrl}`);
  }
  if (adminUrl) await checkPortalDoor(adminUrl, fetchImpl);
}

/**
 * The admin portal with no session (decision 762): a request for a page is shown nothing, a form
 * posted without the portal's own origin is refused, and both answers carry the policy that allows
 * no script and no framing.
 *
 * Node's fetch says of itself that it is a script's request (`Sec-Fetch-Mode: cors`), which the
 * portal refuses outright; a client that says nothing is sent to sign in. Either shows no page.
 */
export async function checkPortalDoor(adminUrl: string, fetchImpl = fetch) {
  const page = await fetchImpl(new URL("/members", adminUrl), { redirect: "manual" });
  const to = page.headers.get("location");
  const toSignIn = page.status === 302 && new URL(to ?? "", adminUrl).pathname === "/sign-in";
  if (page.status !== 401 && !toSignIn)
    throw new Error(
      `Admin portal answered ${page.status} to a request with no session, neither a refusal nor a redirect to /sign-in`,
    );
  const post = await fetchImpl(new URL("/sign-out", adminUrl), {
    method: "POST",
    redirect: "manual",
  });
  if (post.status !== 403)
    throw new Error(
      `Admin portal answered ${post.status} to a form posted from elsewhere, not 403`,
    );
  for (const [name, answer] of [
    ["page", page],
    ["refusal", post],
  ] as const) {
    const policy = answer.headers.get("content-security-policy") ?? "";
    if (!policy.includes("default-src 'none'") || !policy.includes("frame-ancestors 'none'"))
      throw new Error(`Admin portal's ${name} carries the content security policy "${policy}"`);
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
  const [apiUrl, webUrl, commit, mcpUrl, benchUrl, siteUrl, adminUrl, feedsUrl, keeperUrl] =
    process.argv.slice(2);
  if (!apiUrl || !webUrl || !commit)
    throw new Error(
      "Usage: check-deploy.ts <api-url> <web-url> <commit> [mcp-url] [bench-url] [site-url] [admin-url] [feeds-url] [keeper-url]",
    );
  for (let attempt = 1; ; attempt++) {
    try {
      await check(
        apiUrl,
        webUrl,
        commit,
        fetch,
        mcpUrl,
        benchUrl,
        siteUrl,
        adminUrl,
        feedsUrl,
        keeperUrl,
      );
      await checkInBrowser(webUrl, commit);
      console.log(
        `API, web app, MCP Worker, bench, admin portal, feeds Worker, keeper and landing page at ${commit}; the web app reaches the API at that commit; the admin portal's door is shut`,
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
