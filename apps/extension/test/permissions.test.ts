/**
 * Decision 505: the extension reaches pages through activeTab, and runs on every page only once
 * the owner allows every site in its options.
 */
import { describe, expect, it } from "vitest";
import { launch } from "./browser.ts";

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
