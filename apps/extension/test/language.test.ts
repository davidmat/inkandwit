/**
 * The extension in the browser's own language (decision 1922): its connect page, its button, and
 * the card on a page, right to left too.
 */
import { readFile } from "node:fs/promises";
import { readCatalogue } from "@library/i18n/catalogue";
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";
import { clickSave, launch } from "./browser.ts";

/** The manifest as it is written, in English. */
const MANIFEST = JSON.parse(
  await readFile(new URL("../manifest.json", import.meta.url), "utf8"),
) as { description: string; action: { default_title: string } };

const SAID = [
  // A Norwegian browser calls its language nb, and Chrome's own list of languages calls it no.
  { language: "nb", code: "nb", dir: "ltr" },
  { language: "pt-PT", code: "pt-BR", dir: "ltr" },
  { language: "he", code: "he", dir: "rtl" },
] as const;

describe("the browser's language", () => {
  it.each(SAID)("is the extension's: $language", async ({ language, code, dir }) => {
    const words = readCatalogue(code);
    const session = await launch({ everySite: false, apiSite: true, language });
    try {
      const connect = session.context
        .pages()
        .find((page) => page.url().endsWith("/connect.html")) as Page;
      await expect
        .poll(() => connect.locator("html").getAttribute("lang"), { timeout: 5000 })
        .toBe(code);
      expect(await connect.locator("html").getAttribute("dir")).toBe(dir);
      expect(await connect.locator("#connect").textContent()).toBe(words.Connect);
      expect(await connect.locator("h2").textContent()).toBe(words["How to use it"]);
      // What is filled in later is still in the translated sentence.
      expect(await connect.locator("#save-key kbd").count()).toBe(1);
      expect(await connect.title()).toBe(words["Connect to Ink & Wit"]);

      session.api.files.set("/static/page.html", {
        type: "text/html",
        body: "<!doctype html><html lang=en><title>Page</title><p>Every saved page passes through a queue of stages.</p></html>",
      });
      const page = await session.context.newPage();
      await page.goto(`${session.api.url}/static/page.html`);
      await clickSave(session, page);
      const ui = page.locator("library-extension-ui");
      await expect.poll(() => ui.getAttribute("dir")).toBe(dir);
      await expect
        .poll(() => ui.locator(".shelf").allTextContents())
        .toEqual([words.Reading, words.Reference]);
      expect(await ui.locator("textarea").getAttribute("placeholder")).toBe(words["Add a note"]);
      // The manifest's own words: the button's title in the language, and the summary too once
      // it has a translation. Until then it is the English, as any sentence without one.
      const shown = await session.worker.evaluate(() => {
        const { action, description } = chrome.runtime.getManifest();
        return { title: action?.default_title, description };
      });
      expect(shown.title).toBe(words[MANIFEST.action.default_title]);
      expect(shown.description).toBe(words[MANIFEST.description] ?? MANIFEST.description);
      if (process.env.DRAWN) {
        await connect.screenshot({ path: `${process.env.DRAWN}/connect-${code}.png` });
        await page.screenshot({ path: `${process.env.DRAWN}/card-${code}.png` });
      }
    } finally {
      await session.close();
    }
  });
});
