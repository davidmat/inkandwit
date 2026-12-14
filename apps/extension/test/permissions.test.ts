/**
 * Decision 505: the extension reaches pages through activeTab, and runs on every page only once
 * the owner allows every site in its options.
 */
import { describe, expect, it } from "vitest";
import { clickSave, launch } from "./browser.ts";

const registered = (session: Awaited<ReturnType<typeof launch>>) =>
  session.worker.evaluate(async () => {
    const library = (globalThis as unknown as { library: { syncLiveScript(): Promise<boolean> } })
      .library;
    await library.syncLiveScript();
    return (await chrome.scripting.getRegisteredContentScripts()).map((script) => ({
      id: script.id,
      matches: script.matches,
    }));
  });

describe("site access", () => {
  it("does not run on every page while every site is not allowed", async () => {
    const session = await launch({ everySite: false });
    try {
      expect(await registered(session)).toEqual([]);
      const options = await session.context.newPage();
      const id = new URL(session.worker.url()).host;
      await options.goto(`chrome-extension://${id}/options.html`);
      expect(await options.locator("#every-site").isChecked()).toBe(false);
    } finally {
      await session.close();
    }
  });

  it("saves a page through the toolbar button without every site, adding its script on demand", async () => {
    // The fake API's own origin is the one host the extension has without every site, as
    // activeTab gives it the tab the owner acted on; a test cannot press the toolbar button.
    const session = await launch({ everySite: false });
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
        .toContain("Saved to Ink & Wit");
    } finally {
      await session.close();
    }
  });

  it("runs on every page once every site is allowed, and the options say so", async () => {
    const session = await launch({ everySite: true });
    try {
      expect(await registered(session)).toEqual([
        { id: "live-page", matches: ["http://*/*", "https://*/*"] },
      ]);
      const options = await session.context.newPage();
      const id = new URL(session.worker.url()).host;
      await options.goto(`chrome-extension://${id}/options.html`);
      await expect.poll(() => options.locator("#every-site").isChecked()).toBe(true);
    } finally {
      await session.close();
    }
  });
});
