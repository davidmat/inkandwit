/**
 * Builds the app's web parts. What the reader draws with goes into `InkAndWit/Reader` (not in
 * the repository): the page, its script and styles, and the fonts. Also the app's words in every
 * language, the script Safari runs in a shared page, and the demo library the app's tests and
 * pictures are drawn with, from the web app's own fixtures, which only the staging build carries.
 *
 *   node scripts/build-reader.ts
 */
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  bothWays,
  readerWords,
  writeAppCatalogues,
  writeReaderLanguages,
} from "@library/i18n/apple-build";
import { build } from "esbuild";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const OUT = at("../InkAndWit/Reader");
const DEMO_DIR = at("../InkAndWit/Demo");

type Token = { name: string; value: { light: string; dark: string } | string };

/** The colours of the design tokens as custom properties, by day and by night. */
async function colours(): Promise<string> {
  const tokens = JSON.parse(await readFile(at("../../../docs/design/riso-tokens.json"), "utf8"));
  const of = (theme: "light" | "dark") =>
    (tokens.color.tokens as Token[])
      .map(({ name, value }) => `--${name}:${typeof value === "string" ? value : value[theme]}`)
      .join(";");
  return `:root{${of("light")}}@media (prefers-color-scheme:dark){:root{${of("dark")}}}\n`;
}

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
await build({
  entryPoints: { reader: at("../reader/reader.ts") },
  outdir: OUT,
  bundle: true,
  minify: true,
  format: "esm",
  // Mermaid is large and few texts hold a diagram: it is loaded when one does.
  splitting: true,
  chunkNames: "chunk-[hash]",
  target: "safari26",
  logLevel: "warning",
  plugins: [readerWords()],
});
await build({
  entryPoints: { reader: at("../reader/reader.css") },
  outdir: OUT,
  bundle: true,
  minify: true,
  assetNames: "[name]-[hash]",
  // WebKit reads woff2; the older formats the packages also name are left out.
  loader: { ".woff2": "file", ".woff": "empty", ".ttf": "empty" },
  target: "safari26",
  logLevel: "warning",
});
const css = `${OUT}/reader.css`;
await writeFile(css, (await colours()) + (await bothWays(await readFile(css, "utf8"))));
await writeReaderLanguages(`${OUT}/words.js`);
await cp(at("../reader/index.html"), `${OUT}/index.html`);

// The app's words in every language, which Xcode compiles (docs/translations.md).
writeAppCatalogues();

// What Safari runs in a page that is shared (share/page.ts), and the app in a page it keeps.
await build({
  entryPoints: [at("../share/page.ts")],
  outfile: at("../InkAndWitShare/Page.js"),
  bundle: true,
  minify: true,
  format: "iife",
  globalName: "ExtensionPreprocessingJS",
  target: "safari26",
  logLevel: "warning",
});
await cp(at("../InkAndWitShare/Page.js"), `${OUT}/keep.js`);

const demo = await build({
  stdin: {
    contents: 'export { DEMO } from "./demo"; export { STORE } from "./store-demo";',
    resolveDir: at("."),
    loader: "ts",
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
  logLevel: "warning",
});
const source = Buffer.from(demo.outputFiles[0]?.contents ?? []).toString("base64");
const { DEMO, STORE } = (await import(`data:text/javascript;base64,${source}`)) as {
  DEMO: unknown;
  STORE: unknown;
};
await rm(DEMO_DIR, { recursive: true, force: true });
await mkdir(DEMO_DIR, { recursive: true });
await writeFile(`${DEMO_DIR}/demo.json`, JSON.stringify(DEMO));
await writeFile(`${DEMO_DIR}/store.json`, JSON.stringify(STORE));
