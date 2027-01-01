// @vitest-environment node
/**
 * The app in other languages (decisions 1915 to 1917): the words of the page's language are drawn,
 * an Arabic page runs from right to left, and long words push nothing off a phone.
 */
import { describe, it } from "vitest";
import { designHarness, named } from "./kit.ts";

const harness = designHarness(5217);

const openIn = (language: string, screen: string, size: "phone" | "desktop") =>
  harness.open(named(screen), size, "light", "ready", async (page) => {
    await page.addInitScript((code) => localStorage.setItem("library-language", code), language);
  });

describe("a page in another language", () => {
  it("says its words, and says which language they are", async ({ expect }) => {
    const page = await openIn("de", "library-reading", "desktop");
    expect(await page.locator("html").getAttribute("lang")).toBe("de");
    expect(await page.locator("nav").first().textContent()).toContain("Enzyklopädie");
    await page.close();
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
