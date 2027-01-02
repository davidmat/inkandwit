// @vitest-environment node
/**
 * The app in other languages (decisions 1915 to 1917): the words of the page's language are drawn,
 * an Arabic page runs from right to left, and long words push nothing off a phone.
 */
import { readCatalogue } from "@library/i18n/catalogue";
import { describe, it } from "vitest";
import { ONE_LINE } from "../../src/one-line.ts";
import { designHarness, named } from "./kit.ts";

const harness = designHarness(5217);

const openIn = (
  language: string,
  screen: string,
  size: "phone" | "desktop",
  state: "ready" | "signed-out" = "ready",
) =>
  harness.open(named(screen), size, "light", state, async (page) => {
    await page.addInitScript((code) => localStorage.setItem("library-language", code), language);
  });

describe("a page in another language", () => {
  it("says its words, and says which language they are", async ({ expect }) => {
    const page = await openIn("de", "library-reading", "desktop");
    expect(await page.locator("html").getAttribute("lang")).toBe("de");
    expect(await page.locator("nav").first().textContent()).toContain("Enzyklopädie");
    await page.close();
  });

  it("says a constant inside a sentence in the page's language too (#1278)", async ({ expect }) => {
    // What Ink & Wit is, in one line (decision 1955), is a constant that two cards put into a
    // sentence of their own: the line and the sentence around it are both the page's language.
    for (const language of ["de", "ar", "ja"]) {
      const line = readCatalogue(language)[ONE_LINE];
      expect(line, language).toBeTruthy();
      expect(line).not.toBe(ONE_LINE);
      for (const screen of ["sign-in", "sign-up"]) {
        const page = await openIn(language, screen, "phone", "signed-out");
        const said = await page.locator("body").textContent();
        expect(said, `${screen} in ${language}`).toContain(line);
        expect(said, `${screen} in ${language}`).not.toContain("A library with a Librarian");
        await page.close();
      }
    }
  });

  it("runs from right to left in Arabic", async ({ expect }) => {
    const page = await openIn("ar", "library-reading", "desktop");
    expect(await page.locator("html").getAttribute("dir")).toBe("rtl");
    const [side, main] = await Promise.all([
      page.locator("nav").first().boundingBox(),
      page.locator("main").boundingBox(),
    ]);
    expect(side?.x).toBeGreaterThan(main?.x ?? 0);
    await page.close();
  });

  for (const language of ["de", "el", "fi", "ru", "he"])
    it(`stays inside a phone in ${language}`, async ({ expect }) => {
      for (const screen of ["reader-highlight", "periodicals", "membership"]) {
        const page = await openIn(language, screen, "phone");
        const over = await page.evaluate(() => {
          const wide = document.documentElement.clientWidth;
          return [...document.querySelectorAll(".reader-bar > *, .tabbar > *, h1")]
            .filter((e) => {
              const box = e.getBoundingClientRect();
              return box.width > 0 && (box.right > wide + 1 || box.left < -1);
            })
            .map((e) => e.textContent);
        });
        expect(over, `${screen} in ${language}`).toEqual([]);
        await page.close();
      }
    });
});
