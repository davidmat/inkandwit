// @vitest-environment node
/** The app where it is not drawn as usual: on paper, in forced colours, with less motion. */
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";
import { designHarness, named } from "./kit.ts";

const harness = designHarness(5231);

/** What is drawn of a selector: how many of its elements take room on the page. */
const drawn = (page: Page, selector: string) =>
  page.evaluate(
    (of) => [...document.querySelectorAll(of)].filter((el) => el.getClientRects().length).length,
    selector,
  );

const APP = [
  ".sidebar",
  ".topbar",
  ".tabbar",
  ".skip-link",
  ".reader-bar",
  ".content button",
  ".content input",
  ".reader-rail > :not(.sources)",
  ".feed-list",
].join(", ");

describe("on paper (#964)", () => {
  it("holds the text and nothing of the app, in the day's colours", async () => {
    for (const [name, words] of [
      ["reader-article", "Seventy years of AI research"],
      ["encyclopedia-page", "Agent scaffolding"],
      ["periodicals-entry", "Seventy years of AI research"],
      ["draft", null],
    ] as const) {
      for (const size of ["desktop", "phone"] as const) {
        const page = await harness.open(named(name), size, "dark", "ready");
        try {
          // The app's own choice of the night theme gives way too.
          await page.evaluate(() => {
            document.documentElement.dataset.theme = "dark";
          });
          expect(await drawn(page, APP), `${name} on a screen`).toBeGreaterThan(0);
          await page.emulateMedia({ media: "print", colorScheme: "dark" });
          expect(await drawn(page, APP), `${name}, ${size}`).toBe(0);
          expect(await drawn(page, ".content h1, .title-input"), name).toBeGreaterThan(0);
          if (words) expect(await page.locator(".content").textContent()).toContain(words);
          else
            expect(
              await page
                .locator(".draft-paper")
                .evaluate((el) => getComputedStyle(el, "::before").content),
            ).toContain("Calm technology asks for attention");
          const ink = await page.evaluate(() => {
            const text = document.querySelector(".reader p, .generated p, .draft-paper") as Element;
            return getComputedStyle(text).color.match(/\d+/g)?.map(Number) ?? [];
          });
          expect(Math.max(...ink.slice(0, 3)), `${name}: dark ink`).toBeLessThan(100);
          if (name === "reader-article")
            expect(
              await page
                .locator("mark")
                .first()
                .evaluate((el) => getComputedStyle(el).printColorAdjust),
            ).toBe("exact");
        } finally {
          await page.close();
        }
      }
    }
  });
});

describe("forced colours (#963)", () => {
  it("tells what is chosen, how far and what is new", async () => {
    const ground = (page: Page, selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((el) => getComputedStyle(el).backgroundColor);
    for (const [name, chosen, other] of [
      [
        "library-reading",
        '.sidebar .nav[aria-current="page"]',
        ".sidebar .nav:not([aria-current])",
      ],
      ["library-reading", ".progress-bar > span", ".progress-bar"],
      [
        "periodicals-entry",
        '.segmented button[aria-pressed="true"]',
        '.segmented button[aria-pressed="false"]',
      ],
      ["periodicals-entry", ".entry-row .unread-dot", ".entry-row"],
      [
        "membership-device",
        ".segments label:has(input:checked)",
        ".segments label:not(:has(input:checked))",
      ],
    ] as const) {
      const page = await harness.open(named(name), "desktop", "light", "ready");
      try {
        await page.emulateMedia({ forcedColors: "active", colorScheme: "light" });
        expect(await ground(page, chosen), chosen).not.toBe(await ground(page, other));
      } finally {
        await page.close();
      }
    }
  });
});

describe("less motion (#965)", () => {
  it("opens and closes the phone's drawer without sliding it", async () => {
    const page = await harness.open(named("library-reading"), "phone", "light", "ready");
    try {
      const sliding = (open: boolean) =>
        page.evaluate((now) => {
          const app = document.querySelector(".app") as HTMLElement;
          if (now) app.dataset.drawer = "open";
          return getComputedStyle(document.querySelector(".sidebar") as Element)
            .transitionDuration.split(",")
            .some((time) => Number.parseFloat(time) > 0);
        }, open);
      expect(await sliding(true)).toBe(true);
      await page.emulateMedia({ reducedMotion: "reduce" });
      expect(await sliding(true)).toBe(false);
    } finally {
      await page.close();
    }
  });
});
