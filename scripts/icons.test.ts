import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { APP_ICON, FAVICON, MARK_MODULE } from "./icons.ts";
import { MARK } from "./mark.ts";

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

describe("app icons", () => {
  it("are drawn from the current mark (run `pnpm --filter @library/scripts icons`)", async () => {
    expect(await read("apps/web/public/favicon.svg")).toBe(FAVICON);
    expect(await read("apps/site/public/favicon.svg")).toBe(FAVICON);
    expect(await read("docs/public/favicon.svg")).toBe(FAVICON);
    expect(await read("apps/web/src/mark-path.ts")).toBe(MARK_MODULE);
    // The landing page has no script, so its stamp carries the outline itself.
    expect(await read("apps/site/index.html")).toContain(`d="${MARK}"`);
    for (const [path, words] of Object.entries(APP_ICON)) {
      expect(await read(`apps/apple/InkAndWit/AppIcon.icon/${path}`)).toBe(words);
    }
  });

  it("are linked from the web app", async () => {
    const html = await read("apps/web/index.html");
    for (const href of [
      "/favicon.ico",
      "/favicon.svg",
      "/apple-touch-icon.png",
      "/manifest.webmanifest",
    ]) {
      expect(html).toContain(`href="${href}"`);
    }
    // The web manifest is written at build time; apps/web/test/manifest.test.ts checks its icons.
  });

  it("are set in the extension's manifest", async () => {
    const manifest = JSON.parse(await read("apps/extension/manifest.json")) as {
      icons: Record<string, string>;
      action: { default_icon: Record<string, string> };
    };
    expect(manifest.icons).toEqual({
      "16": "icons/16.png",
      "32": "icons/32.png",
      "48": "icons/48.png",
      "128": "icons/128.png",
    });
    expect(manifest.action.default_icon).toEqual({ "16": "icons/16.png", "32": "icons/32.png" });
  });
});
