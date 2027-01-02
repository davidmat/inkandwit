// @vitest-environment node
/**
 * How the built app starts (#857), and that a later version of it reads what an earlier one kept
 * (#855): in Chromium, on the screens' demo data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { KEPT_TOO_OLD } from "../src/failures";
import { type BuiltApp, openControlled, startBuiltApp } from "./built-app";

vi.setConfig({ testTimeout: 90_000 });

/** A page of the Encyclopedia. */
const PAGE = "/encyclopedia/pg1";

let app: BuiltApp;

beforeAll(async () => {
  app = await startBuiltApp({ main: {} });
}, 180_000);

afterAll(async () => {
  await app?.close();
});

/** Opens an address with the account's answer held back, and says what was asked meanwhile. */
async function askedBeforeMe(path: string) {
  app.signIn("u1");
  const me = { id: "u1", name: "Dana", admin: true };
  app.answer = (method, asked) =>
    method === "GET" && asked === "/me" ? { status: 200, body: me, delayMs: 1_500 } : undefined;
  // No service worker, so every request is the page's own.
  const context = await app.browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const asked: string[] = [];
  let answered = false;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (!answered && request.method() === "GET") asked.push(`${url.pathname}${url.search}`);
  });
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/me") answered = true;
  });
  await page.goto(`${app.origin}${path}`);
  await expect.poll(() => answered, { timeout: 10_000 }).toBe(true);
  return { asked, context, page };
}

describe("the app's start", () => {
  it("asks for the Library's first screen beside the account, and for each thing once", async () => {
    const { asked, context, page } = await askedBeforeMe("/");
    try {
      const reads = asked.filter((url) => !/\.[a-z0-9]+$/i.test(url));
      for (const path of ["/me", "/shelves", "/up-next"])
        expect(
          reads.filter((url) => url === path),
          path,
        ).toHaveLength(1);
      expect(reads.filter((url) => url.startsWith("/items?"))).toHaveLength(1);
      await page.getByText("The bitter lesson, revisited").first().waitFor();
    } finally {
      app.answer = undefined;
      await context.close();
    }
  });

  it("asks for an item's text before the reader's own code has come", async () => {
    const { asked, context, page } = await askedBeforeMe("/items/a1");
    try {
      const content = asked.indexOf("/items/a1/content");
      const reader = asked.findIndex((url) => /\/assets\/.*items.*\.js$/.test(url));
      expect(content, asked.join("\n")).toBeGreaterThan(-1);
      expect(asked.filter((url) => url === "/items/a1/content")).toHaveLength(1);
      if (reader > -1) expect(content, asked.join("\n")).toBeLessThan(reader);
      await page.locator('[data-testid="reader"] p').first().waitFor();
    } finally {
      app.answer = undefined;
      await context.close();
    }
  });

  it("fetches the words of the browser's language alone, and starts in it offline too (decision 1916)", async () => {
    app.signIn("u1");
    const context = await app.browser.newContext({ locale: "de-AT", serviceWorkers: "allow" });
    const page = await context.newPage();
    try {
      const words: string[] = [];
      page.on("request", (r) => r.url().includes("/assets/words-") && words.push(r.url()));
      await page.goto(`${app.origin}/encyclopedia`);
      await page.getByRole("heading", { level: 1, name: "Enzyklopädie" }).waitFor();
      expect(words).toHaveLength(1);
      expect(words[0]).toContain("/assets/words-de-");
      await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
      await page.reload();
      await page.getByRole("heading", { level: 1, name: "Enzyklopädie" }).waitFor();
      await context.setOffline(true);
      await page.reload();
      await page.getByRole("heading", { level: 1, name: "Enzyklopädie" }).waitFor();
    } finally {
      await context.close();
    }
  });

  it("shows a visitor the sign-in card, and no failure", async () => {
    app.signIn(null);
    const context = await app.browser.newContext();
    const page = await context.newPage();
    try {
      await page.goto(`${app.origin}/`);
      await page.getByRole("button", { name: /Sign in with a passkey/ }).waitFor();
      expect(await page.getByRole("alert").count()).toBe(0);
    } finally {
      await context.close();
    }
  });
});

describe("what an earlier version kept", () => {
  it("opens offline without a field the app has since been given, and says so where it cannot", async () => {
    app.signIn("u1");
    const { context, page } = await openControlled(app, PAGE);
    try {
      await page.reload();
      await page.locator(".page-body").first().waitFor();
      await page.goto(`${app.origin}/items/a1`);
      await page.locator('[data-testid="reader"] p').first().waitFor();
      const keep = (path: string, without: string, within?: string) =>
        page.evaluate(
          async ({ url, without, within }) => {
            const cache = await caches.open("library-api-u1");
            const kept = await cache.match(url);
            if (!kept) return false;
            const answer = (await kept.json()) as Record<string, unknown>;
            const from = within ? (answer[within] as Record<string, unknown>[]) : [answer];
            for (const thing of from) delete thing[without];
            await cache.put(
              url,
              new Response(JSON.stringify(answer), { headers: kept.headers, status: 200 }),
            );
            return from.length > 0;
          },
          { url: `${app.apiUrl}${path}`, without, within },
        );
      // Two fields that came later, as an answer from before them: both have a default.
      await expect.poll(() => keep("/items/a1", "mediaPlaces")).toBe(true);
      await expect.poll(() => keep("/pages/pg1", "reason", "revisions")).toBe(true);
      await context.setOffline(true);
      await page.goto(`${app.origin}/items/a1`);
      await page.locator('[data-testid="reader"] p').first().waitFor();
      await page.goto(`${app.origin}${PAGE}`);
      await page.locator(".page-body").first().waitFor();
      expect(await page.getByRole("alert").count()).toBe(0);

      // One the app cannot do without: a sentence, and never the schema's words.
      expect(await keep("/pages/pg1", "title")).toBe(true);
      await page.reload();
      await page.getByText(KEPT_TOO_OLD).first().waitFor();
      expect(await page.getByText("invalid_type").count()).toBe(0);
    } finally {
      await context.close();
    }
  });
});
