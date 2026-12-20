/**
 * Decision 506: the extension reaches a page only through activeTab, when the owner acts on it.
 */
import { describe, expect, it } from "vitest";
import { clickSave, launch } from "./browser.ts";

describe("site access", () => {
  it("runs on no page by itself", async () => {
    const session = await launch({ everySite: false });
    try {
      const scripts = await session.worker.evaluate(() =>
        chrome.scripting.getRegisteredContentScripts(),
      );
      expect(scripts).toEqual([]);
      const manifest = await session.worker.evaluate(() => chrome.runtime.getManifest());
      expect(manifest.content_scripts).toBeUndefined();
      expect(manifest.host_permissions).toBeUndefined();
      expect(manifest.optional_host_permissions).toBeUndefined();
      expect(manifest.options_ui).toBeUndefined();
    } finally {
      await session.close();
    }
  });

  it("saves a page without every site, adding its script on demand", async () => {
    // The fake API's own origin is the one site this build may script, standing in for the tab
    // activeTab grants; a test cannot press the toolbar button, so the grant itself is untested.
    const session = await launch({ everySite: false, apiSite: true });
    try {
      const { api } = session;
      api.files.set("/static/plain.html", {
        type: "text/html; charset=utf-8",
        body: `<!doctype html><html lang="en"><head><title>Plain</title></head><body><article><h1>Plain</h1>
<p>Every saved page passes through a queue of stages, and each stage can be retried on its own.</p>
<p>The snapshot is kept, so extraction can run again later with a better extractor than today.</p>
</article></body></html>`,
      });
      const page = await session.context.newPage();
      await page.goto(`${api.url}/static/plain.html`);
      const ui = page.locator("library-extension-ui");
      expect(await ui.count()).toBe(0);
      expect(await clickSave(session, page)).toBeTruthy();
      await expect
        .poll(() => ui.locator(".confirmation").textContent())
        .toContain("Saved to Ink\u00a0&\u00a0Wit");
    } finally {
      await session.close();
    }
  });
});
