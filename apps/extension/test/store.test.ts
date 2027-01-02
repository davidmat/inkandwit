/**
 * The Chrome Web Store build (decision 500): what the store is sent differs from the unpacked
 * build only in its manifest, and neither names a site (decision 507).
 */
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildExtension, sitesNamed, storeVersion } from "../build.ts";

const manifestOf = async (dir: string) =>
  JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")) as Record<string, unknown>;

/**
 * The store's summary by language. It is the manifest's description, or, where the build keeps
 * the manifest's words as Chrome's messages, the message of that name in each language's file.
 */
async function summariesOf(dir: string): Promise<Record<string, string>> {
  const description = (await manifestOf(dir)).description as string;
  const name = /^__MSG_(\w+)__$/.exec(description)?.[1];
  if (!name) return { en: description };
  const locales = await readdir(join(dir, "_locales"));
  const summaries: Record<string, string> = {};
  for (const locale of locales) {
    const messages = JSON.parse(
      await readFile(join(dir, "_locales", locale, "messages.json"), "utf8"),
    ) as Record<string, { message: string } | undefined>;
    summaries[locale] = messages[name]?.message ?? "";
  }
  return summaries;
}

const options = {
  apiUrl: "https://api.inkandwit.app",
  webUrl: "https://members.inkandwit.app",
};

describe("the store build", () => {
  it("has no key, a four-part version and the production API", async () => {
    const outdir = await mkdtemp(join(tmpdir(), "library-store-"));
    await buildExtension({ ...options, outdir, storeBuild: 181, versionName: "abc1234" });
    const manifest = await manifestOf(outdir);
    expect(manifest.key).toBeUndefined();
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+\.181$/);
    expect(manifest.version_name).toBe(`${manifest.version as string} (abc1234)`);
    const background = await readFile(join(outdir, "background.js"), "utf8");
    expect(background).toContain("https://api.inkandwit.app");
    // The page UI's shadow root is closed outside the tests, so pages cannot read it (#247):
    // only a test build turns the open root on.
    const content = await readFile(join(outdir, "content.js"), "utf8");
    expect(content).toMatch(/OPEN_SHADOW\s*=\s*(false|!1)/);
  });

  it("says in the store's summary what it does and what it can see, in the room the store gives (decision 1961)", async () => {
    const summaries = await summariesOf(
      await buildExtension({
        ...options,
        outdir: await mkdtemp(join(tmpdir(), "library-store-")),
        storeBuild: 1,
      }),
    );
    const summary = summaries.en as string;
    // The store takes a summary of 132 characters at most, in every language it is sent in.
    for (const [locale, words] of Object.entries(summaries)) {
      expect(words, locale).not.toBe("");
      expect(words.length, locale).toBeLessThanOrEqual(132);
    }
    // What it does for the library, and what it can see. It is no read-later app's button
    // (decision 1955), so it does not call itself one.
    expect(summary).toMatch(/^Save any page to your Ink & Wit library/);
    expect(summary).not.toMatch(/read.later/i);
    expect(summary).toMatch(/reads only the tab you act on/);
    // The page the listing is pasted from says the same sentence.
    const listing = await readFile(
      new URL("../../../docs/chrome-web-store.md", import.meta.url),
      "utf8",
    );
    expect(listing).toContain(`: ${summary}\n`);
  });

  it("keeps the key in the unpacked build, so its ID stays the one the API knows", async () => {
    const outdir = await mkdtemp(join(tmpdir(), "library-unpacked-"));
    await buildExtension({ ...options, outdir });
    const manifest = await manifestOf(outdir);
    expect(typeof manifest.key).toBe("string");
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("asks only for the permissions the store listing explains", async () => {
    const manifest = await manifestOf(
      await buildExtension({
        ...options,
        outdir: await mkdtemp(join(tmpdir(), "library-store-")),
        storeBuild: 1,
      }),
    );
    // docs/chrome-web-store.md gives a reason for each; a new one needs a reason there too.
    expect(manifest.permissions).toEqual(["activeTab", "contextMenus", "scripting", "storage"]);
    expect(manifest.optional_permissions).toBeUndefined();
  });

  it("names no site at all, in the store build and in the unpacked one (decision 507)", async () => {
    for (const storeBuild of [1, undefined]) {
      const manifest = await manifestOf(
        await buildExtension({
          ...options,
          outdir: await mkdtemp(join(tmpdir(), "library-store-")),
          ...(storeBuild ? { storeBuild } : {}),
        }),
      );
      // Every place the store counts as site access. One match pattern, even for the extension's
      // own API, is a host permission to the store and brings its in-depth review.
      for (const key of [
        "host_permissions",
        "optional_host_permissions",
        "content_scripts",
        "web_accessible_resources",
        "externally_connectable",
        "declarative_net_request",
        "options_ui",
      ])
        expect(manifest[key], key).toBeUndefined();
      expect(sitesNamed(manifest)).toEqual([]);
      for (const permission of manifest.permissions as string[])
        expect(permission, "a permission, not a match pattern").toMatch(/^[a-zA-Z.]+$/);
      expect(manifest.permissions).not.toContain("tabs");
      expect(manifest.permissions).not.toContain("webRequest");
      expect(manifest.permissions).not.toContain("cookies");
    }
  });

  it("packs the connect page, since no page outside the extension can sign it in", async () => {
    const outdir = await buildExtension({
      ...options,
      outdir: await mkdtemp(join(tmpdir(), "library-store-")),
      storeBuild: 1,
    });
    const html = await readFile(join(outdir, "connect.html"), "utf8");
    expect(html).toContain('src="connect.js"');
    // Manifest V3 pages run no inline script.
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/);
    const script = await readFile(join(outdir, "connect.js"), "utf8");
    expect(script).toContain("https://api.inkandwit.app");
    expect(script).toContain("/extension-sign-in");
    await readFile(join(outdir, "connect.css"), "utf8");
  });

  it("finds a site wherever a manifest names one", () => {
    expect(
      sitesNamed({ permissions: ["activeTab", "storage"], action: { default_title: "Save" } }),
    ).toEqual([]);
    expect(sitesNamed({ host_permissions: ["https://api.inkandwit.app/*"] })).toHaveLength(1);
    expect(sitesNamed({ permissions: ["storage", "<all_urls>"] })).toEqual(["<all_urls>"]);
    expect(sitesNamed({ content_scripts: [{ matches: ["*://example.com/*"] }] })).toHaveLength(1);
    expect(
      sitesNamed({ externally_connectable: { matches: ["https://members.inkandwit.app/*"] } }),
    ).toHaveLength(1);
  });

  it("gives every later commit a higher version", () => {
    expect(storeVersion("0.4.0", 181)).toBe("0.4.0.181");
    expect(() => storeVersion("0.4.0", 65536)).toThrow();
    expect(() => storeVersion("0.4", 1)).toThrow();
  });
});
