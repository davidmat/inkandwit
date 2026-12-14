/**
 * Builds the extension into a directory Chrome can load: bundles the service worker and the
 * content script with esbuild and writes the manifest with the version and the API's address.
 *
 *   node build.ts                          production API, into dist/
 *   API_URL=… WEB_URL=… node build.ts      another environment
 *   STORE_BUILD=<n> node build.ts          the Chrome Web Store build (decision 500)
 *
 * The manifest names no site at all: pages are reached through activeTab (decisions 505 and 506),
 * and the API through ordinary cross-origin requests with the extension's own session (decision
 * 507). Only test builds (`everySite`, `sites`) name sites.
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
  /**
   * For the tests only: the build asks for every site and runs the content script on every page,
   * because a test cannot click the toolbar button to grant activeTab (decision 506). The store
   * and deploy builds never do.
   */
  everySite?: boolean;
  /**
   * For the tests only: sites the build may script, standing in for the tab `activeTab` grants
   * when the owner clicks the toolbar button, which a test cannot do.
   */
  sites?: string[];
  /**
   * For the tests only: the page UI's shadow root is open, because Playwright reaches only into
   * open ones. Every other build closes it, so pages cannot read it (#247).
   */
  openShadow?: boolean;
}

/**
 * Every string in a manifest that names a site: a URL, a match pattern or `<all_urls>`. The
 * Chrome Web Store treats any of them as a host permission, even one for the extension's own API,
 * and a host permission brings its in-depth review (decision 507).
 */
export function sitesNamed(manifest: unknown): string[] {
  const found: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === "string") {
      if (value.includes("://") || value.includes("<all_urls>") || value.includes("*"))
        found.push(value);
    } else if (value && typeof value === "object") Object.values(value).forEach(walk);
  };
  walk(manifest);
  return found;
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
    __OPEN_SHADOW__: JSON.stringify(options.openShadow === true),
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
  // The extension's own page for connecting it to the library (decision 507).
  await build({
    ...common,
    entryPoints: [join(here, "src/connect.ts")],
    outfile: join(outdir, "connect.js"),
    format: "esm",
  });
  for (const file of ["content.css", "connect.css", "connect.html"])
    await copyFile(join(here, "src", file), join(outdir, file));
  await cp(join(here, "icons"), join(outdir, "icons"), { recursive: true });

  const pkg = JSON.parse(await readFile(join(here, "package.json"), "utf8")) as { version: string };
  const manifest = JSON.parse(await readFile(join(here, "manifest.json"), "utf8")) as Record<
    string,
    unknown
  >;
  manifest.version = pkg.version;
  // No site, not even the API's (decision 507): the store treats any as a host permission.
  const sites = [...(options.sites ?? []), ...(options.everySite ? ["<all_urls>"] : [])];
  if (sites.length) manifest.host_permissions = sites;
  if (options.everySite)
    manifest.content_scripts = [
      {
        matches: ["http://*/*", "https://*/*"],
        js: ["content.js"],
        css: ["content.css"],
        run_at: "document_idle",
      },
    ];
  if (options.storeBuild !== undefined) {
    delete manifest.key;
    manifest.version = storeVersion(pkg.version, options.storeBuild);
  }
  // A build that is not for the tests never names a site: it fails here, before it is packed.
  if (!options.everySite && !options.sites?.length) {
    const sites = sitesNamed(manifest);
    if (sites.length) throw new Error(`The manifest names a site: ${sites.join(", ")}`);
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
