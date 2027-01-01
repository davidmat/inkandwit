/**
 * The web app's response headers (milestone 21, decision 1085), as the `_headers` file Workers
 * static assets read. Written at build time, because the policy names the environment's API and
 * the hash of the one script that is in `index.html` itself.
 *
 * The app shows pages from the open web, so the policy is the second lock behind the reader's own
 * cleaning: a script that slipped through would not run, and could send nothing anywhere but to
 * the API. Pictures, recordings and videos of saved pages come from anywhere; frames only from the
 * two players the reader starts.
 */
import { createHash } from "node:crypto";
import type { Plugin } from "vite";
import { APP_LINKS_PATH } from "./app-links";

/** The players the reader and an item's page put in a frame (`packages/reader/src/players.ts`). */
export const FRAMES = ["https://www.youtube-nocookie.com", "https://player.vimeo.com"] as const;

/** The scripts written into a page itself, as the policy names them. */
export function inlineScripts(html: string): string[] {
  const inline = html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi);
  return [...inline].map(
    ([, code]) =>
      `'sha256-${createHash("sha256")
        .update(code ?? "")
        .digest("base64")}'`,
  );
}

/** The service worker's file, which is served with a policy of its own. */
export const WORKER_PATH = "/sw.js";

/**
 * The policy of a page, or of the service worker. The worker asks for the pictures of other sites
 * itself, to hand them to the page and to keep them for reading offline (`picture` in
 * `src/sw.ts`), and what a worker asks for is held to `connect-src` whatever it is for. So under
 * the page's policy no picture of another site reached a page the worker serves (decision 1181).
 * The worker runs the app's own file and nothing a page holds, so it may ask any site.
 */
export function contentPolicy(api: string, html: string, worker = false): string {
  const origin = new URL(api).origin;
  return [
    "default-src 'self'",
    `script-src ${["'self'", ...inlineScripts(html)].join(" ")}`,
    // KaTeX, Mermaid and PDF.js place what they draw with style attributes.
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    `img-src 'self' data: blob: https: http: ${origin}`,
    `media-src 'self' blob: https: http: ${origin}`,
    `connect-src 'self' ${worker ? "https: http: " : ""}${origin}`,
    `frame-src ${FRAMES.join(" ")}`,
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export const securityHeaders = (api: string, html: string): Record<string, string> => ({
  "Content-Security-Policy": contentPolicy(api, html),
  "X-Content-Type-Options": "nosniff",
  // The app names itself to no other site (decision 1180): X's video host refuses a recording
  // asked for from a page it does not know, and a recording has no attribute to say otherwise.
  // YouTube is the opposite, so each player's frame carries a policy of its own (`FRAME_REFERRER`
  // in `packages/reader/src/players.ts`).
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "Strict-Transport-Security": "max-age=31536000",
});

/** A file whose name holds the hash of its content never changes: it is not asked about again. */
export const FOR_GOOD = "public, max-age=31536000, immutable";

/** Cloudflare reads at most 100 rules; three are spoken for. */
export const ASSET_RULES = 90;

/**
 * The files under `/assets/` a browser may keep for good (#952), the largest first where there are
 * more than there is room for. Each by its own name and never as `/assets/*`: for a name that is
 * gone Cloudflare answers the app's page with 200, and under such a rule a browser would keep that
 * page in the file's place for a year (#949).
 */
export function keptForGood(files: readonly { path: string; bytes: number }[]): string[] {
  return files
    .filter(({ path }) => /^\/assets\/.+-[\w-]{8}\.(js|mjs|css|woff2)$/.test(path))
    .sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path))
    .slice(0, ASSET_RULES)
    .map(({ path }) => path);
}

/**
 * The `_headers` file. Every rule that matches a path is applied, in the order of the patterns'
 * bytes (so `/*` first), and a header named twice is joined, which for a content policy means
 * both hold: the worker's rule takes the page's policy off (`! `) before it gives its own.
 */
export function headersFile(api: string, html: string, assets: readonly string[] = []): string {
  const lines = Object.entries(securityHeaders(api, html)).map(
    ([name, value]) => `  ${name}: ${value}`,
  );
  const policy = "Content-Security-Policy";
  return [
    "/*",
    ...lines,
    "",
    WORKER_PATH,
    `  ! ${policy}`,
    `  ${policy}: ${contentPolicy(api, html, true)}`,
    "",
    // Its name has no ending to tell its type by, and iOS reads it as JSON alone (decision 1403).
    APP_LINKS_PATH,
    "  Content-Type: application/json",
    "",
    ...assets.flatMap((path) => [path, `  Cache-Control: ${FOR_GOOD}`, ""]),
  ].join("\n");
}

export function headersPlugin(): Plugin {
  let api = "http://localhost:8787";
  return {
    name: "library-headers",
    apply: "build",
    // After Vite has written index.html, whose own script the policy names.
    enforce: "post",
    configResolved(config) {
      api = config.env.VITE_API_URL || api;
    },
    generateBundle(_options, bundle) {
      if (this.environment && this.environment.name !== "client") return;
      const page = bundle["index.html"];
      if (page?.type !== "asset") throw new Error("No index.html to write the headers for");
      const files = Object.values(bundle).map((file) => ({
        path: `/${file.fileName}`,
        bytes: file.type === "chunk" ? file.code.length : file.source.length,
      }));
      this.emitFile({
        type: "asset",
        fileName: "_headers",
        source: headersFile(api, String(page.source), keptForGood(files)),
      });
    },
  };
}
