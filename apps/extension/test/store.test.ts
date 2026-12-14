/**
 * The Chrome Web Store build (decision 500): what the store is sent differs from the unpacked
 * build only in its manifest.
 */
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildExtension, storeVersion } from "../build.ts";

const manifestOf = async (dir: string) =>
  JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")) as Record<string, unknown>;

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
  });

  it("keeps the key in the unpacked build, so its ID stays the one the API knows", async () => {
    const outdir = await mkdtemp(join(tmpdir(), "library-unpacked-"));
    await buildExtension({ ...options, outdir });
    const manifest = await manifestOf(outdir);
    expect(typeof manifest.key).toBe("string");
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("asks only for the permissions the store listing explains, and no site but the API", async () => {
    const manifest = await manifestOf(
      await buildExtension({
        ...options,
        outdir: await mkdtemp(join(tmpdir(), "library-store-")),
        storeBuild: 1,
      }),
    );
    // docs/chrome-web-store.md gives a reason for each; a new one needs a reason there too.
    expect(manifest.permissions).toEqual(["activeTab", "contextMenus", "scripting", "storage"]);
    expect(manifest.host_permissions).toEqual(["https://api.inkandwit.app/*"]);
    // No site beyond the API, not even as an optional permission (decision 506).
    expect(manifest.optional_host_permissions).toBeUndefined();
    expect(manifest.options_ui).toBeUndefined();
    expect(manifest.content_scripts).toBeUndefined();
    expect(JSON.stringify(manifest)).not.toContain("<all_urls>");
  });

  it("names no site anywhere in the store manifest but the API (decision 506)", async () => {
    const manifest = await manifestOf(
      await buildExtension({
        ...options,
        outdir: await mkdtemp(join(tmpdir(), "library-store-")),
        storeBuild: 1,
      }),
    );
    // Every place the store counts as site access: host and optional host permissions, content
    // script matches, web-accessible resources, externally_connectable and network rules.
    for (const key of [
      "optional_host_permissions",
      "content_scripts",
      "web_accessible_resources",
      "externally_connectable",
      "declarative_net_request",
      "options_ui",
    ])
      expect(manifest[key], key).toBeUndefined();
    const patterns: string[] = [];
    const walk = (value: unknown): void => {
      if (typeof value === "string") {
        if (value.includes("://") || value.includes("<all_urls>") || value.includes("*"))
          patterns.push(value);
      } else if (value && typeof value === "object") Object.values(value).forEach(walk);
    };
    walk(manifest);
    expect(patterns).toEqual(["https://api.inkandwit.app/*"]);
    expect(manifest.permissions).not.toContain("tabs");
    expect(manifest.permissions).not.toContain("webRequest");
  });

  it("gives every later commit a higher version", () => {
    expect(storeVersion("0.4.0", 181)).toBe("0.4.0.181");
    expect(() => storeVersion("0.4.0", 65536)).toThrow();
    expect(() => storeVersion("0.4", 1)).toThrow();
  });
});
