/**
 * Builds the extension into a directory Chrome can load: bundles the service worker and the
 * content script with esbuild and writes the manifest with the version and the API's address.
 *
 *   node build.ts                          production API, into dist/
 *   API_URL=… WEB_URL=… node build.ts      another environment
 *   STORE_BUILD=<n> node build.ts          the Chrome Web Store build (decision 500)
 */
import { copyFile, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));

export interface BuildOptions {
  apiUrl: string;
  webUrl: string;
  outdir: string;
  /** Recorded in the manifest's version_name, e.g. the commit. */
  versionName?: string;
  /**
   * Builds the package uploaded to the Chrome Web Store (decision 500): no `key`, because the
   * store gives the item its own ID, and a fourth version part that only goes up (the number of
   * commits on main), because the store refuses a version it has seen.
   */
  storeBuild?: number;
}

/** The store build's version: the package version with the build number as a fourth part. */
export function storeVersion(packageVersion: string, build: number): string {
  if (!/^\d+\.\d+\.\d+$/.test(packageVersion)) {
    throw new Error(`The package version ${packageVersion} is not three numbers`);
  }
  if (!Number.isInteger(build) || build < 0 || build > 65535) {
    throw new Error(`The store build number ${build} is not a whole number from 0 to 65535`);
  }
  return `${packageVersion}.${build}`;
}

export async function buildExtension(options: BuildOptions): Promise<string> {
  const { outdir } = options;
  await rm(outdir, { recursive: true, force: true });
  await mkdir(outdir, { recursive: true });
  const define = {
    __API_URL__: JSON.stringify(options.apiUrl.replace(/\/$/, "")),
    __WEB_URL__: JSON.stringify(options.webUrl.replace(/\/$/, "")),
  };
  const common = {
    bundle: true,
    target: "chrome125",
    define,
    legalComments: "none" as const,
    logLevel: "warning" as const,
  };
  await build({
    ...common,
    entryPoints: [join(here, "src/background.ts")],
    outfile: join(outdir, "background.js"),
    format: "esm",
  });
  await build({
    ...common,
    entryPoints: [join(here, "src/content.ts")],
    outfile: join(outdir, "content.js"),
    format: "iife",
  });
  await copyFile(join(here, "src/content.css"), join(outdir, "content.css"));
  await cp(join(here, "icons"), join(outdir, "icons"), { recursive: true });

  const pkg = JSON.parse(await readFile(join(here, "package.json"), "utf8")) as { version: string };
  const manifest = JSON.parse(await readFile(join(here, "manifest.json"), "utf8")) as Record<
    string,
    unknown
  >;
  manifest.version = pkg.version;
  if (options.storeBuild !== undefined) {
    delete manifest.key;
    manifest.version = storeVersion(pkg.version, options.storeBuild);
  }
  if (options.versionName)
    manifest.version_name = `${manifest.version as string} (${options.versionName})`;
  await writeFile(join(outdir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return outdir;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const outdir = await buildExtension({
    apiUrl: process.env.API_URL ?? "https://api.inkandwit.app",
    webUrl: process.env.WEB_URL ?? "https://members.inkandwit.app",
    outdir: process.env.OUT_DIR ?? join(here, "dist"),
    ...(process.env.COMMIT ? { versionName: process.env.COMMIT.slice(0, 7) } : {}),
    ...(process.env.STORE_BUILD ? { storeBuild: Number(process.env.STORE_BUILD) } : {}),
  });
  console.log(`Built the extension into ${outdir}`);
}
