// @vitest-environment node
/**
 * Touch sizes are for touch (decision 788, #359): the sizes a finger needs where the pointer is a
 * finger, and a few rules a phone asks for. The walk over every screen, which measures each
 * control against a finger, is in `walk.ts` (#480).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SCREENS, type Screen, startHarness } from "../screens/harness.ts";

vi.setConfig({ testTimeout: 300_000 });

let harness: Awaited<ReturnType<typeof startHarness>>;

beforeAll(async () => {
  harness = await startHarness(5193);
}, 120_000);

afterAll(async () => {
  await harness?.close();
});

function named(name: string): Screen {
  const screen = SCREENS.find((s) => s.name === name);
  if (!screen) throw new Error(`No screen named ${name}`);
  return screen;
}

describe("touch sizes are for touch (decision 788)", () => {
  const SMALL = "nav.reader-bar button.small";

  it("draws a small button at 36 on a phone and leaves it at 30 with a mouse", async () => {
    const heights: Record<string, number> = {};
    for (const size of ["phone", "desktop"] as const) {
      const page = await harness.open(named("reader-article"), size, "light", "ready");
      try {
        expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(
          size === "phone",
        );
        heights[size] = await page
          .locator(SMALL)
          .first()
          .evaluate((el) => el.getBoundingClientRect().height);
      } finally {
        await page.close();
      }
    }
    expect(heights).toEqual({ phone: 36, desktop: 30 });
  });

  it("keeps Done and Archive a thumb's edge apart in the reader", async () => {
    const page = await harness.open(named("reader-article"), "phone", "light", "ready");
    try {
      const done = await page
        .getByRole("button", { name: "Mark as read", exact: true })
        .boundingBox();
      const archive = await page
        .getByRole("button", { name: "Archive", exact: true })
        .boundingBox();
      if (!done || !archive) throw new Error("Done or Archive is not shown");
      expect(archive.x - (done.x + done.width)).toBeGreaterThanOrEqual(8);
    } finally {
      await page.close();
    }
  });

  it("sets a field's text at 16 pixels or more, so the iPhone does not zoom in on it", async () => {
    const small: string[] = [];
    for (const name of [
      "search",
      "membership-librarian",
      "membership-publicist",
      "membership-memories",
      "add-dialog",
      "chat",
      "encyclopedia",
    ]) {
      const page = await harness.open(named(name), "phone", "light", "ready");
      try {
        small.push(
          ...(await page.evaluate(() =>
            [...document.querySelectorAll<HTMLElement>("input, select, textarea")]
              .filter((el) => !el.matches('[type="checkbox"], [type="radio"], [type="file"]'))
              .filter((el) => el.getClientRects().length > 0)
              .filter((el) => Number.parseFloat(getComputedStyle(el).fontSize) < 16)
              .map((el) => `${el.tagName.toLowerCase()} ${getComputedStyle(el).fontSize}`),
          )),
        );
      } finally {
        await page.close();
      }
    }
    expect(small).toEqual([]);
  });

  it("keeps the site's name in a Library row as text on every screen, and the original in the row's menu (#364)", async () => {
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("library-reading"), size, "light", "ready");
      try {
        const row = page.locator(".lib-row").first();
        expect(await page.locator(".lib-row .meta a").count(), size).toBe(0);
        expect(((await row.locator(".meta").textContent()) ?? "").trim(), size).not.toBe("");
        await row.getByRole("button", { name: /^More for / }).click();
        await expect
          .poll(() => row.getByRole("link", { name: "Open original" }).isVisible(), {
            message: size,
          })
          .toBe(true);
      } finally {
        await page.close();
      }
    }
  });
});
