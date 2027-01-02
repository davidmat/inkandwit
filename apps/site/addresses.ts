/**
 * The addresses the pages are built with (decision 1484). The deploy gives those of its
 * environment: `VITE_API_URL`, where the request slip posts (decision 810), `VITE_WEB_URL`, the app
 * that "Sign in" and "Create an account" open, and `VITE_SITE_URL`, the site itself, for its
 * sitemap. A local build has the local ones.
 *
 * The extension is in the Chrome Web Store once, for everybody, so every environment links to
 * production's item: the one `apps/api/wrangler.jsonc` names, unless the repository variable the
 * API is deployed with replaces it (`VITE_EXTENSION_STORE_ID`).
 */
import { readFileSync } from "node:fs";
import { LANGUAGES, sitePath } from "@library/i18n/languages";
import type { Plugin } from "vite";

type Env = Record<string, string | undefined>;

/** The item production's API names; staging and a local API name none (`scripts/store-item.test.ts`). */
function storeItem(): string {
  const config = readFileSync(new URL("../api/wrangler.jsonc", import.meta.url), "utf8");
  const id = config.match(/"EXTENSION_STORE_ID": "([a-p]{32})"/)?.[1];
  if (!id) throw new Error("apps/api/wrangler.jsonc names no Chrome Web Store item");
  return id;
}

export function addresses(env: Env): Record<string, string> {
  return {
    VITE_API_URL: env.VITE_API_URL || "http://localhost:8787",
    VITE_WEB_URL: env.VITE_WEB_URL || "http://localhost:5173",
    VITE_SITE_URL: env.VITE_SITE_URL || "http://localhost:5175",
    VITE_EXTENSION_URL: `https://chromewebstore.google.com/detail/${env.VITE_EXTENSION_STORE_ID || storeItem()}`,
  };
}

/** The pages a search engine may list, the first two in every language. The answers to the slip and the 404 say `noindex`. */
export const LISTED = [
  "/",
  "/support",
  "/privacy",
  "/bot",
  "/terms",
  ...LANGUAGES.flatMap(({ code }) => [`${sitePath(code)}/`, `${sitePath(code)}/support`]),
];

export const sitemap = (site: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${LISTED.map((path) => `  <url><loc>${site}${path}</loc></url>`).join("\n")}
</urlset>
`;

export const robots = (site: string) => `User-agent: *\nAllow: /\n\nSitemap: ${site}/sitemap.xml\n`;

/** Writes `sitemap.xml` and `robots.txt`, which both name the site's own address. */
export const sitemapPlugin = (): Plugin => ({
  name: "sitemap",
  generateBundle() {
    const site = process.env.VITE_SITE_URL as string;
    this.emitFile({ type: "asset", fileName: "sitemap.xml", source: sitemap(site) });
    this.emitFile({ type: "asset", fileName: "robots.txt", source: robots(site) });
  },
});
