/**
 * Builds the packages the API Worker keeps apart from its main file (decision 1603), each as one
 * module in `dist/apart/`. Cloudflare reads a Worker's main file whole before it takes a version,
 * and refuses one that takes too long to start (error 10021); a module that is only imported when
 * it is used is not read until then. The files in `src/apart/` stand in for these packages in the
 * bundle and import them from here (`alias` in wrangler.jsonc, whose `build` runs this).
 *
 *   node scripts/apart.ts
 */
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const api = dirname(dirname(fileURLToPath(import.meta.url)));
const out = join(api, "dist", "apart");

/** Each package with the directory of the one that depends on it, where its version is found. */
const APART: Record<string, { name: string; from: string; fallback?: true }> = {
  unpdf: { name: "unpdf", from: "node_modules/@library/extractor" },
  webauthn: { name: "@simplewebauthn/server", from: "." },
  openai: { name: "openai", from: "node_modules/@earendil-works/pi-ai", fallback: true },
  anthropic: {
    name: "@anthropic-ai/sdk",
    from: "node_modules/@earendil-works/pi-ai",
    fallback: true,
  },
  google: { name: "@google/genai", from: "node_modules/@earendil-works/pi-ai" },
};

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await Promise.all(
  Object.entries(APART).map(([file, { name, from, fallback }]) =>
    build({
      stdin: {
        contents: `export * from "${name}";${fallback ? `\nexport { default } from "${name}";` : ""}`,
        resolveDir: realpathSync(join(api, from)),
      },
      outfile: join(out, `${file}.mjs`),
      bundle: true,
      format: "esm",
      target: "es2024",
      // As Wrangler bundles the rest of the Worker.
      platform: "browser",
      conditions: ["workerd", "worker", "browser"],
      define: { "process.env.NODE_ENV": '"production"' },
      keepNames: true,
      external: ["node:*", "cloudflare:*", "pdfjs-dist", "pdfjs-dist/*", "@napi-rs/canvas"],
      alias: Object.fromEntries(
        builtinModules.filter((m) => !m.startsWith("_")).map((m) => [m, `node:${m}`]),
      ),
      logLevel: "warning",
    }),
  ),
);
