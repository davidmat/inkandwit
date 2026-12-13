/**
 * The landing page (issue #198, decision 590). Turborepo builds it before `test` (turbo.json); these tests read the
 * built pages in `dist/` and then open them in Chromium for axe (WCAG 2.1 A and AA, which includes
 * contrast) in both colour schemes, on a phone and a desktop width.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));
const PAGES = ["index.html", "privacy.html", "404.html"];
const html = (page: string) => readFileSync(join(DIST, page), "utf8");

describe("built pages", () => {
  it.each(PAGES)("%s carries the commit, a title and no script", (page) => {
    const text = html(page);
    expect(text).toMatch(/<meta name="library-commit" content="[^"%]+"/);
    expect(text).toMatch(/<title>[^<]*Ink &amp; Wit[^<]*<\/title>/);
    expect(text).not.toMatch(/<script/i);
  });

  it.each(PAGES)("%s loads nothing from another origin", (page) => {
    // Links may go elsewhere; stylesheets, fonts, images and icons come from this site.
    const loaded = [...html(page).matchAll(/<(?:link|img|source)\b[^>]*>/g)]
      .map((m) => m[0])
      .filter((tag) => !/rel="canonical"/.test(tag))
      .flatMap((tag) => [...tag.matchAll(/\b(?:href|src|srcset)="([^"]+)"/g)].map((m) => m[1]));
    expect(loaded.length).toBeGreaterThan(0);
    for (const url of loaded) expect(url, url).toMatch(/^\//);
  });

  it.each(PAGES)("%s spells the name one way", (page) => {
    const text = html(page).replace(/<[^>]+>/g, " ");
    expect(text).not.toMatch(/Ink&amp;Wit|InkWit|Inkwit|Ink \+ Wit|Ink and Wit/);
  });

  it("the one action is Sign in, to the members' site", () => {
    const text = html("index.html");
    expect(text).toMatch(/href="https:\/\/members\.inkandwit\.app\/?"[^>]*>\s*Sign in/);
  });

  it("every picture the page names was drawn", () => {
    const named = new Set(
      [...html("index.html").matchAll(/\/screenshots\/[\w.-]+\.png/g)].map((m) => m[0]),
    );
    expect(named.size).toBeGreaterThan(0);
    for (const path of named) expect(existsSync(join(DIST, path)), path).toBe(true);
  });

  it("sends a content security policy and inlines nothing it would block", () => {
    expect(CSP).toMatch(/default-src 'none'/);
    const css = readdirSync(join(DIST, "assets")).filter((f) => f.endsWith(".css"));
    for (const file of [...PAGES, ...css.map((f) => `assets/${f}`)])
      expect(readFileSync(join(DIST, file), "utf8"), file).not.toContain("data:");
  });

  it("links to the privacy page and the docs", () => {
    const text = html("index.html");
    expect(text).toContain('href="/privacy"');
    // The docs' own address until docs.inkandwit.app is set up (docs/inkandwit-move.md, steps
    // 6 to 8); GitHub Pages redirects it to the custom domain once that is set.
    expect(text).toContain("https://davidmat.github.io/library/");
  });
});

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".css": "text/css",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ico": "image/x-icon",
};

/** The content security policy from public/_headers, as the deployed site sends it. */
const CSP = readFileSync(join(DIST, "_headers"), "utf8").match(
  /Content-Security-Policy: (.+)/,
)?.[1];

/**
 * Serves dist/ as Workers static assets would: /privacy is privacy.html, unknown is 404.html, and
 * every answer carries the content security policy.
 */
function serve(): Promise<Server> {
  const server = createServer((req, res) => {
    let path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/") path = "/index.html";
    if (!extname(path)) path += ".html";
    const found = existsSync(join(DIST, path));
    const file = join(DIST, found ? path : "404.html");
    res.writeHead(found ? 200 : 404, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      ...(CSP ? { "content-security-policy": CSP } : {}),
    });
    res.end(readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

describe("accessibility", () => {
  const AXE = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
  let server: Server;
  let browser: Browser;
  let origin: string;

  beforeAll(async () => {
    server = await serve();
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH;
    browser = await chromium.launch(executablePath ? { executablePath } : {});
  });

  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  it.each(["/", "/privacy", "/not-a-page"])(
    "%s loads under its content security policy",
    async (path) => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const blocked: string[] = [];
      page.on("console", (m) => {
        if (/Content Security Policy/i.test(m.text())) blocked.push(m.text());
      });
      try {
        await page.goto(origin + path);
        await page.evaluate(() => document.fonts.ready);
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await page.waitForLoadState("networkidle");
        expect(blocked).toEqual([]);
        // The faces came from this site: Spectral is drawn, not a fallback.
        expect(await page.evaluate(() => document.fonts.check("16px Spectral"))).toBe(true);
      } finally {
        await page.close();
      }
    },
  );

  const cases = ["/", "/privacy", "/not-a-page"].flatMap((path) =>
    (["light", "dark"] as const).flatMap((scheme) =>
      [390, 1440].map((width) => ({ path, scheme, width })),
    ),
  );

  it.each(cases)("$path in $scheme at $width px passes axe", async ({ path, scheme, width }) => {
    // axe is injected as an inline script, which the page's own policy would refuse.
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      colorScheme: scheme,
      bypassCSP: true,
    });
    try {
      const response = await page.goto(origin + path);
      expect(response?.status()).toBe(path === "/not-a-page" ? 404 : 200);
      await page.evaluate(() => document.fonts.ready);
      await page.addScriptTag({ content: AXE });
      const found = await page.evaluate(async () => {
        const axe = (window as unknown as { axe: { run: (...a: unknown[]) => Promise<Result> } })
          .axe;
        interface Result {
          violations: { id: string; nodes: { target: string[] }[] }[];
        }
        const result = await axe.run(document, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
        });
        return result.violations.flatMap((v) => v.nodes.map((n) => `${v.id} ${n.target}`));
      });
      expect(found).toEqual([]);
      // Nothing is wider than the screen.
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBe(0);
    } finally {
      await page.close();
    }
  });
});
