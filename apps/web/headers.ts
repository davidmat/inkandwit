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

export function contentPolicy(api: string, html: string): string {
  const origin = new URL(api).origin;
  return [
    "default-src 'self'",
    `script-src ${["'self'", ...inlineScripts(html)].join(" ")}`,
    // KaTeX, Mermaid and PDF.js place what they draw with style attributes.
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    `img-src 'self' data: blob: https: http: ${origin}`,
    `media-src 'self' blob: https: http: ${origin}`,
    `connect-src 'self' ${origin}`,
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
  // YouTube refuses to play for a page that does not say which site it is.
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "Strict-Transport-Security": "max-age=31536000",
});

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
      const lines = Object.entries(securityHeaders(api, String(page.source))).map(
        ([name, value]) => `  ${name}: ${value}`,
      );
      this.emitFile({
        type: "asset",
        fileName: "_headers",
        source: `/*\n${lines.join("\n")}\n`,
      });
    },
  };
}
