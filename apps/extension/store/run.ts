/**
 * Runs store/assets.ts. It reuses the tests' browser harness, whose stand-in API imports workspace
 * sources that only a bundler resolves, so it is bundled with esbuild first (as the tests are by
 * Vitest) and run from node_modules/.cache.
 */
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const outfile = join(here, "../node_modules/.cache/store-assets.mjs");
await mkdir(dirname(outfile), { recursive: true });
await build({
  entryPoints: [join(here, "assets.ts")],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["playwright", "playwright-core", "esbuild"],
  plugins: [
    {
      // The bundle lives elsewhere: each file keeps its own import.meta.url.
      name: "source-urls",
      setup(plugin) {
        plugin.onLoad({ filter: /\.ts$/ }, async ({ path }) => ({
          loader: "ts",
          contents: (await readFile(path, "utf8")).replaceAll(
            "import.meta.url",
            JSON.stringify(pathToFileURL(path).href),
          ),
        }));
      },
    },
  ],
  logLevel: "warning",
});
await import(pathToFileURL(outfile).href);
