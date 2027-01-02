/**
 * The build step (decision 1915): hands over the English of the app's files and of the packages it
 * shows, and makes a file of each language that is fetched only by a page in it.
 */
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { Plugin } from "vite";
import { readCatalogue } from "./catalogue.ts";
import { plainKey } from "./compile.ts";
import { LANGUAGES } from "./languages.ts";
import { logicalStyles } from "./logical.ts";
import { compileSource, findMessages, isSource } from "./sources.ts";

/** What every compiled file imports: the packages it stands in do not all depend on this one. */
const WORDS = "virtual:library-words";

/** A made-up language for looking at the app: what is not in brackets was never handed over. */
const PSEUDO = "xx";

/** The file of a language's words, for a page in it alone: no device keeps it ahead of use. */
export const isWords = (path: string): boolean =>
  /^\/assets\/words-[\w-]+-[\da-f]{10}\.js$/.test(path);

export function translationsPlugin(): Plugin {
  let codes: string[] = LANGUAGES.map(({ code }) => code);
  /** Each language's words as a script, by its path. */
  let files: Map<string, string> | undefined;

  function wordsFiles() {
    if (files) return files;
    const said = [...findMessages().keys()];
    files = new Map();
    for (const code of codes) {
      const all = code === PSEUDO ? {} : readCatalogue(code);
      // A catalogue holds what other apps say too, and what this one no longer does.
      const words = Object.fromEntries(
        said.flatMap((text) =>
          code === PSEUDO
            ? [[text, `⟦${plainKey(text)}⟧`]]
            : Object.hasOwn(all, text)
              ? [[text, all[text]]]
              : [],
        ),
      );
      const script = `libraryWords=${JSON.stringify({ code, words })}`;
      const hash = createHash("sha256").update(script).digest("hex").slice(0, 10);
      files.set(`/assets/words-${code}-${hash}.js`, script);
    }
    return files;
  }

  async function headScript(): Promise<string> {
    const at = Object.fromEntries(
      [...wordsFiles().keys()].map((path, i) => [codes[i] as string, path]),
    );
    const { outputFiles } = await build({
      entryPoints: [fileURLToPath(new URL("./head.ts", import.meta.url))],
      bundle: true,
      minify: true,
      write: false,
      format: "iife",
      target: "es2022",
      // The names of the languages are in this small script too; letters as they are.
      charset: "utf8",
      define: { WORDS_AT: JSON.stringify(at) },
    });
    return (outputFiles[0]?.text ?? "").trim();
  }

  return {
    name: "library-translations",
    enforce: "pre",
    config: () => ({ css: { postcss: { plugins: [logicalStyles as never] } } }),
    configResolved({ mode }) {
      if (mode === "screens") codes = [...codes, PSEUDO];
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const script = wordsFiles().get((request.url ?? "").replace(/\?.*$/, ""));
        if (script === undefined) return next();
        response.setHeader("content-type", "text/javascript; charset=utf-8");
        response.end(script);
      });
    },
    async transformIndexHtml(html) {
      // After what names the page's letters, which a browser looks for in its first kilobyte.
      const script = `<script>${await headScript()}</script>`;
      return html.replace("</title>", () => `</title>\n    ${script}`);
    },
    generateBundle() {
      if (this.environment && this.environment.name !== "client") return;
      for (const [path, source] of wordsFiles())
        this.emitFile({ type: "asset", fileName: path.slice(1), source });
    },
    resolveId: (id) => (id === WORDS ? `\0${WORDS}` : null),
    load: (id) => (id === `\0${WORDS}` ? 'export { $say, $draw } from "@library/i18n";' : null),
    transform(code, id) {
      const path = id.replace(/\?.*$/, "");
      if (!isSource(path)) return null;
      const compiled = compileSource(code, path, WORDS);
      return compiled && { code: compiled.code, map: null };
    },
  };
}
