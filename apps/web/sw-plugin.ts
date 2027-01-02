/**
 * The service worker's build (epic #131, part 2; decision 524). After Vite has written the app,
 * this plugin lists the files to keep on the device, gives the list a version from their
 * contents, and bundles `src/sw.ts` with both written in as `sw.js`. Only `vite build` runs it:
 * `vite dev` and the screens harness have no service worker. Built with `VITE_SERVICE_WORKER=off`,
 * `sw.js` removes itself and its caches instead (the way back).
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isWords } from "@library/i18n/vite";
import { build } from "esbuild";
import type { Plugin } from "vite";
import { PDF_FILES } from "./pdf-plugin";

export const SW_PATH = "/sw.js";

/**
 * Files over this size are kept at first use, not ahead of it (PDF.js's worker). The app's entry
 * and what it imports at start are always kept, whatever their size: without them the app does
 * not open offline at all.
 */
export const LARGE = 500 * 1024;

/**
 * Whether a build file is kept ahead of use. Not kept: large files; KaTeX's `.woff` and `.ttf`
 * fonts, which no browser that runs the app asks for, since each has a `.woff2`; what PDF.js asks
 * for by name (`pdf-plugin.ts`), kept with the first PDF that needs it; the manifest's
 * screenshots, which only an install dialog shows; the words of each language, of
 * which a page asks for one (decision 1916); and the files Cloudflare's deploy reads.
 */
export function keptAhead(path: string, size: number, essential = false): boolean {
  if (size > LARGE && !essential) return false;
  if (/\.(woff|ttf)$/.test(path)) return false;
  if (path.startsWith("/screenshots/") || path.startsWith(`/${PDF_FILES}/`)) return false;
  if (isWords(path)) return false;
  if (path === SW_PATH || path.endsWith(".map") || path === "/wrangler.json") return false;
  if (path.startsWith("/.") || path === "/_headers") return false;
  return true;
}

/**
 * Whether a chunk holds nothing but Mermaid (decision 1060): the library is dozens of chunks, one
 * for each kind of diagram, and most libraries hold no diagram. Each is kept at first use.
 */
export function onlyForDiagrams(moduleIds: readonly string[]): boolean {
  return (
    moduleIds.length > 0 &&
    moduleIds.every((id) => /\/node_modules\/(?:mermaid|@mermaid-js\/[^/]+)\//.test(id))
  );
}

function publicFiles(dir: string): string[] {
  if (!dir || !existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const path = join(d, name);
      if (statSync(path).isDirectory()) walk(path);
      else out.push(path);
    }
  };
  walk(dir);
  return out;
}

export function serviceWorkerPlugin(): Plugin {
  let off = false;
  let publicDir = "";
  let api = "http://localhost:8787";
  return {
    name: "library-service-worker",
    apply: "build",
    // After Vite has written index.html and the manifest plugin the manifest.
    enforce: "post",
    configResolved(config) {
      off = config.env.VITE_SERVICE_WORKER === "off";
      publicDir = config.publicDir;
      api = config.env.VITE_API_URL || api;
    },
    async generateBundle(_options, bundle) {
      if (this.environment && this.environment.name !== "client") return;
      const files = new Map<string, Uint8Array | string>();
      for (const file of Object.values(bundle)) {
        if (file.type === "chunk" && onlyForDiagrams(file.moduleIds)) continue;
        files.set(`/${file.fileName}`, file.type === "chunk" ? file.code : file.source);
      }
      // The entry chunk, the chunks it imports statically and their CSS: what opening the app needs.
      const essential = new Set<string>();
      const need = (name: string) => {
        const chunk = bundle[name];
        if (!chunk || essential.has(`/${name}`)) return;
        essential.add(`/${name}`);
        if (chunk.type !== "chunk") return;
        for (const css of chunk.viteMetadata?.importedCss ?? []) essential.add(`/${css}`);
        for (const imported of chunk.imports) need(imported);
      };
      for (const file of Object.values(bundle))
        if (file.type === "chunk" && file.isEntry) need(file.fileName);
      for (const path of publicFiles(publicDir)) {
        files.set(`/${relative(publicDir, path).split(sep).join("/")}`, readFileSync(path));
      }
      const kept: string[] = [];
      const version = createHash("sha256");
      for (const [path, content] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
        const size = typeof content === "string" ? Buffer.byteLength(content) : content.byteLength;
        if (!keptAhead(path, size, essential.has(path))) continue;
        // index.html is asked for as "/": Cloudflare answers /index.html with a redirect.
        kept.push(path === "/index.html" ? "/" : path);
        version.update(path).update(createHash("sha256").update(content).digest("hex"));
      }
      const result = await build({
        entryPoints: [fileURLToPath(new URL("./src/sw.ts", import.meta.url))],
        bundle: true,
        format: "iife",
        target: "es2022",
        minify: true,
        write: false,
        define: {
          __SW_OFF__: JSON.stringify(off),
          __SW_VERSION__: JSON.stringify(version.digest("hex").slice(0, 16)),
          __SW_PRECACHE__: JSON.stringify(off ? [] : kept),
          __SW_API__: JSON.stringify(api),
        },
      });
      const code = result.outputFiles[0]?.text;
      if (!code) throw new Error("The service worker did not build");
      this.emitFile({ type: "asset", fileName: SW_PATH.slice(1), source: code });
    },
  };
}
