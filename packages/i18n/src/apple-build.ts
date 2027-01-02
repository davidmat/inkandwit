/** What the iPhone app's build takes from here: its catalogues, and its reader's words (decision 1924). */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { build, type Plugin } from "esbuild";
import { preprocessCSS, resolveConfig } from "vite";
import { appCatalogues, readAppTexts } from "./apple.ts";
import { readCatalogue } from "./catalogue.ts";
import { LANGUAGES } from "./languages.ts";
import { logicalStyles } from "./logical.ts";
import { compileSource, findReader, HEARD, isReader, ROOT } from "./sources.ts";

const translations = () =>
  Object.fromEntries(LANGUAGES.map(({ code }) => [code, readCatalogue(code)]));

/** Writes the string catalogues beside the sources of the targets, where Xcode finds them. */
export function writeAppCatalogues(): void {
  for (const [path, catalogue] of appCatalogues(readAppTexts(ROOT), HEARD, translations()))
    writeFileSync(join(ROOT, "apps/apple", path), catalogue);
}

const WORDS = "library-words";

/** Hands over the English of the reader's page, as the web app's build does of its own. */
export const readerWords = (): Plugin => ({
  name: "library-translations",
  setup(build) {
    build.onResolve({ filter: /^library-words$/ }, () => ({ path: WORDS, namespace: WORDS }));
    build.onLoad({ filter: /.*/, namespace: WORDS }, () => ({
      contents: `import { $say, speak } from "@library/i18n/say";
        const given = globalThis.libraryWords;
        if (given) speak(given.code, given.words);
        export { $say };`,
      resolveDir: join(ROOT, "apps/apple"),
    }));
    build.onLoad({ filter: /\.ts$/ }, ({ path }) => {
      if (!isReader(path)) return null;
      const code = readFileSync(path, "utf8");
      return { contents: compileSource(code, path, WORDS)?.code ?? code, loader: "ts" };
    });
  },
});

/**
 * The script that gives the page its language and its words before its own runs. They are so few
 * that those of every language are in it, and the page asks for nothing else.
 */
export async function writeReaderLanguages(file: string): Promise<void> {
  const said = [...findReader().keys()];
  const words = Object.fromEntries(
    Object.entries(translations()).map(([code, all]) => [
      code,
      Object.fromEntries(said.flatMap((text) => (all[text] ? [[text, all[text]]] : []))),
    ]),
  );
  mkdirSync(dirname(file), { recursive: true });
  await build({
    stdin: {
      contents: `import { languageFor, languageOf } from "./languages.ts";
        const code = languageFor(navigator.languages);
        globalThis.libraryWords = { code, words: ${JSON.stringify(words)}[code] ?? {} };
        document.documentElement.lang = code;
        if (languageOf(code)?.rtl) document.documentElement.dir = "rtl";`,
      resolveDir: import.meta.dirname,
      loader: "ts",
    },
    bundle: true,
    minify: true,
    charset: "utf8",
    format: "iife",
    target: "safari26",
    outfile: file,
    logLevel: "warning",
  });
}

/** A stylesheet for both directions of writing (decision 1917). */
export async function bothWays(css: string): Promise<string> {
  const config = await resolveConfig(
    {
      configFile: false,
      logLevel: "warn",
      css: { postcss: { plugins: [logicalStyles as never] } },
    },
    "build",
  );
  return (await preprocessCSS(css, "reader.css", config)).code;
}
