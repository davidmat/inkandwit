// @vitest-environment node
/** What the design reviews measured of the reader (see `kit.ts`), kept from slipping back. */
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";
import { tabStops } from "../walk.ts";
import { contrast, designHarness, named, parse, THEMES } from "./kit.ts";

const harness = designHarness(5222);

describe("the reading progress bar (#358)", () => {
  it("has a fill that stands out from its track in both themes", async () => {
    for (const theme of THEMES) {
      // A row's bar has a track of its own. The reader's is a line along the foot of its bar
      // (decision 828), which fills over the bar's paper.
      for (const [name, bar, track] of [
        ["library-reading", ".progress-bar", null],
        ["reader-article", ".reader-progress", ".reader-bar"],
      ] as const) {
        const page = await harness.open(named(name), "desktop", theme, "ready");
        try {
          // The bar is drawn with its row, which a busy machine draws late: a deploy stopped
          // here on a page with no bar yet.
          await page.locator(bar).first().waitFor({ state: "attached" });
          const bars = await page.evaluate(
            ([bar, track]) =>
              [...document.querySelectorAll(bar as string)].map((line) => ({
                track: getComputedStyle(track ? (line.closest(track) as Element) : line)
                  .backgroundColor,
                fill: getComputedStyle(line.firstElementChild as Element).backgroundColor,
              })),
            [bar, track],
          );
          expect(bars.length, `${name} shows a progress bar`).toBeGreaterThan(0);
          for (const bar of bars) {
            expect(
              contrast(parse(bar.fill), parse(bar.track)),
              `${name}, ${theme}: fill ${bar.fill} on track ${bar.track}`,
            ).toBeGreaterThanOrEqual(3);
          }
        } finally {
          await page.close();
        }
      }
    }
  });
});

describe("the reader says where the reader is, and a failed page is no dead end (#375)", () => {
  /** The line in the reader's bar: where it is, and how far it is filled. */
  function line(page: Page) {
    return page.evaluate(() => {
      const bar = document.querySelector(".reader-bar") as HTMLElement;
      const line = bar.querySelector(".reader-progress") as HTMLElement;
      const box = (element: Element) => element.getBoundingClientRect();
      return {
        bar: { top: box(bar).top, bottom: box(bar).bottom },
        top: box(line).top,
        bottom: box(line).bottom,
        filled: box(line.firstElementChild as Element).width / box(line).width,
        now: Number(line.getAttribute("aria-valuenow")),
      };
    });
  }

  it("draws a line along the foot of the bar that fills as the text is read, with the time left", async ({
    expect,
  }) => {
    const page = await harness.open(named("reader-article"), "desktop", "light", "ready");
    try {
      const left = page.locator(".reader-bar .time-left");
      await left.waitFor();
      const top = await line(page);
      // Over the bar's hairline, and 3 pixels tall.
      expect(Math.abs(top.bottom - top.bar.bottom)).toBeLessThan(1);
      expect(top.bottom - top.top).toBe(3);
      expect(top.filled).toBeGreaterThan(0.05);
      expect(top.filled).toBeLessThan(0.6);
      // The time left is beside the moves, on the bar's one row.
      expect(await left.textContent()).toMatch(/^\d+ min left$/);
      const time = await left.boundingBox();
      const done = await page
        .locator(".reader-bar")
        .getByRole("button", { name: "Mark as read" })
        .boundingBox();
      expect((time?.x ?? 0) + (time?.width ?? 0)).toBeLessThanOrEqual(done?.x ?? 0);
      expect(top.bar.bottom - top.bar.top).toBeLessThan(60);
      const minutes = async () => Number.parseInt((await left.textContent()) ?? "", 10);
      const atTop = await minutes();
      // Further down the bar is still there, the line is longer and less time is left.
      await page.mouse.move(800, 420);
      await page.mouse.wheel(0, 1500);
      await expect.poll(async () => (await line(page)).filled).toBeGreaterThan(top.filled + 0.2);
      const down = await line(page);
      expect(down.bar.top).toBe(0);
      expect(Math.abs(down.bottom - down.bar.bottom)).toBeLessThan(1);
      expect(await minutes()).toBeLessThan(atTop);
      // At the end the line is full, and there is no time left to tell.
      await page.mouse.wheel(0, 100_000);
      await expect.poll(async () => (await line(page)).now).toBe(100);
      expect((await line(page)).filled).toBe(1);
      await expect.poll(() => left.count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it("keeps the line in sight on a phone while its bars are away", async ({ expect }) => {
    const page = await harness.open(named("reader-article"), "phone", "light", "ready");
    try {
      // The moves take the phone's row, so the time left is not drawn: it has wrapped under the
      // one line of its room. A screen reader still hears it with the line.
      const left = page.locator(".reader-bar .time-left");
      await left.waitFor({ state: "attached" });
      const drawn = await left.evaluate((time) => {
        const room = (time.parentElement as Element).getBoundingClientRect();
        return time.getBoundingClientRect().top < room.bottom;
      });
      expect(drawn).toBe(false);
      expect(await page.locator(".reader-progress").getAttribute("aria-valuetext")).toMatch(
        /^\d+%, about \d+ min left$/,
      );
      const away = page.locator(".reader-progress-away");
      const opacity = () => away.evaluate((element) => getComputedStyle(element).opacity);
      expect(await opacity()).toBe("0");
      // Scrolled down, the bars leave, and the line is across the top of the window.
      await page.mouse.move(195, 420);
      await page.mouse.wheel(0, 700);
      await expect.poll(opacity).toBe("1");
      expect(await page.evaluate(() => document.documentElement.dataset.bars)).toBe("away");
      expect(await away.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 3 });
      const widths = await page.evaluate(() =>
        [".reader-progress-away > span", ".reader-progress > span"].map(
          (fill) => (document.querySelector(fill) as HTMLElement).style.width,
        ),
      );
      expect(Number.parseFloat(widths[0] as string)).toBeGreaterThan(20);
      expect(widths[0]).toBe(widths[1]);
      // The bars come back with their own line.
      await page.mouse.wheel(0, -80);
      await expect.poll(opacity).toBe("0");
      const back = await line(page);
      expect(back.bar.top).toBe(56);
      expect(back.filled).toBeGreaterThan(0.2);
    } finally {
      await page.close();
    }
    // Only a phone's bars step away: a wide window never draws the second line.
    const desktop = await harness.open(named("reader-article"), "desktop", "light", "ready");
    try {
      await desktop.locator(".reader-progress").waitFor({ state: "attached" });
      expect(await desktop.locator(".reader-progress-away").isVisible()).toBe(false);
    } finally {
      await desktop.close();
    }
  });

  it("offers Retry and Delete where a page could not be read, and the way back in every state", async () => {
    for (const size of ["desktop", "phone"] as const) {
      const failed = await harness.open(named("reader-failed"), size, "light", "ready");
      try {
        const offered = failed.locator(".item-failed");
        await offered.waitFor();
        const bar = failed.locator(".reader-bar");
        expect(await bar.getByRole("link", { name: "Back to the Library" }).isVisible(), size).toBe(
          true,
        );
        // Nothing was read: no shelf moves, no details, no progress, no highlights to make.
        for (const name of ["Mark as read", "Archive", "Details"])
          expect(await bar.getByRole("button", { name, exact: true }).count(), name).toBe(0);
        for (const name of ["Retry", "Delete"])
          expect(await offered.getByRole("button", { name }).isVisible(), name).toBe(true);
        // Its site turned the server away: the member's own browser comes first (decision 1971).
        const first = offered.locator(".failure-actions > *").first();
        expect(await first.textContent(), size).toBe("Open the page");
        expect(await first.isVisible(), size).toBe(true);
        expect(await failed.locator(".reader-progress").count(), size).toBe(0);
        expect(await failed.getByText("No highlights yet").count(), size).toBe(0);
      } finally {
        await failed.close();
      }
      for (const state of ["loading", "error"] as const) {
        const page = await harness.open(named("reader-article"), size, "light", state);
        try {
          const back = page
            .locator(".reader-bar")
            .getByRole("link", { name: "Back to the Library" });
          await back.waitFor();
          expect(await back.isVisible(), `${size}, ${state}`).toBe(true);
        } finally {
          await page.close();
        }
      }
    }
  });
});

describe("what Tab brings into view (#962)", () => {
  it("is never behind a bar that stays in place, down or up a long text", async () => {
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("reader-article"), size, "light", "ready");
      try {
        // A phone's bars slide back when one of them takes the focus: at once, to be measured.
        await page.emulateMedia({ reducedMotion: "reduce" });
        // The demo text has few links: a page of references has one a line.
        await page.evaluate(() => {
          const text = document.querySelector(".content .reader") as HTMLElement;
          for (let i = 0; i < 40; i++) {
            const line = document.createElement("p");
            const link = document.createElement("a");
            link.href = `#line-${i}`;
            link.textContent = `Reference ${i}`;
            line.append(link);
            text.append(line);
          }
        });
        for (const key of ["Tab", "Shift+Tab"] as const) {
          const stops = await tabStops(page, 75, key);
          expect(
            stops.filter((stop) => /Reference/.test(stop.label)).length,
            `${size}, ${key}`,
          ).toBeGreaterThan(20);
          expect(
            stops.filter((stop) => stop.covered).map((stop) => `${stop.label}: ${stop.covered}`),
            `${size}, ${key}`,
          ).toEqual([]);
        }
      } finally {
        await page.close();
      }
    }
  });
});

describe("Escape in the details (#862)", () => {
  it("closes a menu open in the sheet first, and the sheet after it", async ({ expect }) => {
    const page = await harness.open(named("reader-article"), "tablet", "light", "ready");
    try {
      const rail = page.locator("#item-rail");
      if (!(await rail.isVisible()))
        await page.getByRole("button", { name: "Details", exact: true }).click();
      const more = rail.getByRole("button", { name: /^More for this/ }).first();
      await more.click();
      await page.locator(".menu-items").waitFor();
      await page.keyboard.press("Escape");
      expect(await page.locator(".menu-items").count()).toBe(0);
      expect(await rail.isVisible()).toBe(true);
      await page.keyboard.press("Escape");
      await expect.poll(() => rail.isVisible()).toBe(false);
    } finally {
      await page.close();
    }
  });
});
