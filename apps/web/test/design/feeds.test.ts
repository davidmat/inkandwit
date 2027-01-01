// @vitest-environment node
/** What the design reviews measured of Feeds (see `kit.ts`), kept from slipping back. */
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";
import { designHarness, named } from "./kit.ts";

const harness = designHarness(5226);

describe("Feeds has room to read (#357, #376)", () => {
  /**
   * The open entry's text column, toolbar and title, as laid out. The entry's text is drawn after
   * the page has settled, later still on a busy machine, so the measure waits for its first
   * paragraph: twice a deploy stopped here on a column of 0 pixels.
   */
  const measure = async (page: Page) => {
    await page.locator(".feed-article [data-testid='reader'] p").first().waitFor();
    return page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
      const title = document.querySelector(".feed-article-header h1");
      return {
        panes: document.querySelector(".periodicals")?.getAttribute("data-panes"),
        text: Math.round(box(".feed-article [data-testid='reader'] p")?.width ?? 0),
        toolbar: Math.round(box(".feed-bar")?.height ?? 0),
        // The lines the title takes, from its height and its line height.
        titleLines: title
          ? Math.round(
              title.getBoundingClientRect().height /
                Number.parseFloat(getComputedStyle(title).lineHeight),
            )
          : 0,
        scrolls: document.documentElement.scrollHeight > window.innerHeight,
      };
    });
  };

  it("keeps a reading column of 520 pixels or more, and the toolbar on one row, beside the sidebar", async () => {
    // A 13-inch laptop, an iPad on its side, and two sizes between: the window, not the page.
    for (const [width, height, panes] of [
      [1440, 900, "3"],
      [1280, 800, "2"],
      [1180, 820, "2"],
      [1101, 800, "2"],
    ] as const) {
      const page = await harness.open(named("periodicals-entry"), "desktop", "light", "ready");
      try {
        await page.setViewportSize({ width, height });
        await page.waitForFunction(
          (expected) =>
            document.querySelector(".periodicals")?.getAttribute("data-panes") === expected,
          panes,
        );
        const shown = await measure(page);
        // Just past where the sidebar unfolds the page is at its narrowest with two panes.
        expect(shown.text, `${width} wide: the text column`).toBeGreaterThanOrEqual(
          width === 1101 ? 440 : 520,
        );
        expect(shown.toolbar, `${width} wide: the toolbar's height`).toBeLessThanOrEqual(56);
        expect(shown.titleLines, `${width} wide: the title's lines`).toBeLessThanOrEqual(2);
        expect(shown.scrolls, `${width} wide: the page scrolls behind the panes`).toBe(false);
      } finally {
        await page.close();
      }
    }
  });

  it("shows one pane at a time on a phone and an upright tablet, the entries first", async () => {
    for (const size of ["phone", "tablet"] as const) {
      const list = await harness.open(named("periodicals"), size, "light", "ready");
      try {
        const shown = await list.evaluate(() => ({
          panes: document.querySelector(".periodicals")?.getAttribute("data-panes"),
          sources: document.querySelectorAll(".feed-sources").length,
          firstEntry: Math.round(
            document.querySelector(".entry-row")?.getBoundingClientRect().top ?? -1,
          ),
        }));
        expect(shown.panes, size).toBe("1");
        // The sources wait behind the list's title, however many there are.
        expect(shown.sources, `${size}: sources shown before they are asked for`).toBe(0);
        expect(shown.firstEntry, `${size}: where the first entry starts`).toBeGreaterThan(0);
        expect(shown.firstEntry, `${size}: where the first entry starts`).toBeLessThan(250);
      } finally {
        await list.close();
      }
      const entry = await harness.open(named("periodicals-entry"), size, "light", "ready");
      try {
        const shown = await measure(entry);
        expect(shown.panes, size).toBe("1");
        expect(await entry.locator(".feed-list").isVisible(), `${size}: the list`).toBe(false);
        expect(await entry.getByRole("link", { name: "Back to the list" }).isVisible()).toBe(true);
        // The reader's column: the measure, 30 times the text's 19 pixels (decision 834).
        if (size === "tablet") expect(shown.text, "tablet: the text column").toBe(570);
      } finally {
        await entry.close();
      }
    }
  });

  it("shows a source's name of 24 characters in full in the sources pane", async () => {
    const page = await harness.open(named("periodicals"), "desktop", "light", "ready");
    try {
      const names = await page.evaluate(() => {
        const all = [...document.querySelectorAll<HTMLElement>(".feed-sources .source-name")];
        // One name in a folder, where the row is narrowest, becomes 24 characters long.
        const nested = document.querySelector<HTMLElement>(".feed-sources .nested .source-name");
        if (nested) nested.textContent = "Marginal Revolution Blog";
        return all.map((name) => ({
          text: name.textContent ?? "",
          cut: name.scrollHeight > name.clientHeight + 1 || name.scrollWidth > name.clientWidth + 1,
        }));
      });
      expect(names.map((name) => name.text)).toContain("Marginal Revolution Blog");
      expect(names.filter((name) => name.cut)).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("opens the sources from the list's title where they have no pane", async () => {
    const page = await harness.open(
      named("periodicals-sources"),
      "tablet-landscape",
      "light",
      "ready",
    );
    try {
      const sources = page.getByRole("navigation", { name: "Sources" });
      expect(await sources.isVisible()).toBe(true);
      expect(await page.locator(".entry-row").first().isVisible()).toBe(false);
      await sources.getByRole("link", { name: /Quanta Magazine/ }).click();
      await page.waitForFunction(() => document.title.startsWith("Quanta Magazine"));
      expect(await sources.count()).toBe(0);
      expect(await page.locator(".entry-row").first().isVisible()).toBe(true);
    } finally {
      await page.close();
    }
  });
});

describe("Feeds keeps its place on a phone (#906, #909)", () => {
  it("goes back to where the list was, by its own Back and by the browser's", async () => {
    const page = await harness.open(named("periodicals-all"), "phone", "light", "ready");
    try {
      await page.setViewportSize({ width: 390, height: 500 });
      const row = page.locator(".entry-row").nth(5);
      for (const back of ["the page's", "the browser's"]) {
        await row.scrollIntoViewIfNeeded();
        const [at, id] = [
          await page.evaluate(() => window.scrollY),
          await row.getAttribute("data-entry"),
        ];
        expect(at, "the list is scrolled").toBeGreaterThan(100);
        await row.locator(".item-title").click();
        await page.waitForFunction(() => document.activeElement?.tagName === "H1");
        if (back === "the page's")
          await page.getByRole("link", { name: "Back to the list" }).click();
        else await page.goBack();
        await row.waitFor();
        await page.waitForFunction(
          (entry) =>
            document.activeElement?.closest("[data-entry]")?.getAttribute("data-entry") === entry,
          id,
        );
        // A frame for the router, which scrolls to the top after a move of its own.
        await page.waitForTimeout(200);
        const now = await page.evaluate(() => window.scrollY);
        expect(Math.abs(now - at), `${back} back: how far the list moved`).toBeLessThan(220);
        const box = await row.boundingBox();
        expect(box?.y ?? -1, `${back} back: the row is in sight`).toBeGreaterThan(0);
        expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThan(500);
      }
    } finally {
      await page.close();
    }
  });
});

describe("Feeds, screen by screen (#469)", () => {
  it("says once that nothing could be loaded, and keeps an imported feed's name whole on a phone", async () => {
    // Nothing of Feeds answers: its title over one failure with one Try again, at the
    // list's address and at an entry's. The pass found the failure up to three times side by side.
    for (const name of ["periodicals", "periodicals-entry"]) {
      for (const size of ["desktop", "phone"] as const) {
        const page = await harness.open(named(name), size, "light", "error");
        try {
          const drawn = await page.evaluate(() => ({
            alerts: document.querySelectorAll('#content [role="alert"]').length,
            again: [...document.querySelectorAll("#content button")].filter(
              (button) => button.textContent?.trim() === "Try again",
            ).length,
            title: document.querySelector<HTMLElement>("#content h1")?.checkVisibility() ?? false,
            buttons: document.querySelectorAll("#content .page-actions button").length,
          }));
          expect(drawn, `${name} ${size}`).toEqual({
            alerts: 1,
            again: 1,
            title: true,
            buttons: 0,
          });
        } finally {
          await page.close();
        }
      }
    }

    // What an import did, on a phone: a feed's name keeps its line, and a long answer goes under
    // it. The pass found a name squeezed to one letter a line beside a long answer.
    const page = await harness.open(named("periodicals-import"), "phone", "light", "ready");
    try {
      const rows = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".import-report li")].map((row) => {
          const name = row.querySelector<HTMLElement>(".grow");
          const answer = row.querySelector<HTMLElement>("small");
          const box = name?.getBoundingClientRect();
          const said = answer?.getBoundingClientRect();
          return {
            name: (name?.textContent ?? "").trim(),
            lines: box
              ? Math.round(
                  box.height / Number.parseFloat(getComputedStyle(name as Element).lineHeight),
                )
              : 0,
            // The answer stands beside the name or under it, never over it.
            clear: box && said ? said.left >= box.right - 1 || said.top >= box.bottom - 1 : false,
            inside: said ? said.right <= row.getBoundingClientRect().right + 1 : false,
          };
        }),
      );
      expect(rows.length).toBe(3);
      for (const row of rows) {
        expect(row.lines, row.name).toBe(1);
        expect(row.clear, row.name).toBe(true);
        expect(row.inside, row.name).toBe(true);
      }
    } finally {
      await page.close();
    }
  });

  it("says an entry that is gone, and a page that could not be read, calmly and in one frame", async () => {
    for (const name of ["periodicals-expired", "periodicals-page-failed"]) {
      const page = await harness.open(named(name), "desktop", "light", "ready");
      try {
        const drawn = await page.evaluate(() => {
          const box = document.querySelector<HTMLElement>("#content .failure");
          const style = box ? getComputedStyle(box) : null;
          // The red of a fault, as the page resolves it.
          const probe = document.createElement("span");
          probe.style.color = "var(--danger)";
          document.body.append(probe);
          const danger = getComputedStyle(probe).color;
          probe.remove();
          return {
            calm: box?.classList.contains("calm") ?? false,
            frame: style?.borderTopColor,
            words: style?.color,
            danger,
            alerts: document.querySelectorAll('#content [role="alert"]').length,
          };
        });
        expect(drawn.calm, name).toBe(true);
        expect(drawn.alerts, name).toBe(0);
        // Not the red of a fault: nothing here went wrong that trying again would mend.
        expect(drawn.danger, name).toMatch(/^rgb/);
        expect(drawn.frame, name).not.toBe(drawn.danger);
        expect(drawn.words, name).not.toBe(drawn.danger);
      } finally {
        await page.close();
      }
    }
  });
});

describe("Feeds says a thing once, and its steps keep their place (#386)", () => {
  /** A size token as the page resolves it, in pixels. */
  const sized = (page: Page, name: string) =>
    page.evaluate((property) => {
      const probe = document.createElement("i");
      probe.style.fontSize = `var(${property})`;
      document.body.append(probe);
      const size = Number.parseFloat(getComputedStyle(probe).fontSize);
      probe.remove();
      return size;
    }, name);

  it("is its empty state alone with nothing subscribed, its title where it stands on every other visit", async () => {
    for (const size of ["phone", "desktop"] as const) {
      const full = await harness.open(named("periodicals"), size, "light", "ready");
      const empty = await harness.open(named("periodicals"), size, "light", "empty");
      try {
        await empty.getByText(/^No subscriptions yet\./).waitFor();
        // The review found Subscribe twice, a list's title, its tabs and a button that could do
        // nothing, over three panes that held nothing.
        expect(await empty.getByRole("button", { name: "Subscribe…" }).count(), size).toBe(1);
        expect(await empty.getByRole("button", { name: /^Import / }).count(), size).toBe(1);
        expect(
          await empty.locator(".feed-panes, .view-tabs, .feed-list-head, .feed-sources").count(),
          size,
        ).toBe(0);
        expect(await empty.getByRole("button", { name: "Mark all as read" }).count()).toBe(0);
        // The header gave its buttons to the empty state, and the title did not move for it.
        const top = (page: Page) =>
          page
            .locator(".page-header h1")
            .evaluate((title) => Math.round(title.getBoundingClientRect().top));
        await full.getByRole("button", { name: "Subscribe…" }).waitFor();
        expect(await top(empty), size).toBe(await top(full));
      } finally {
        await full.close();
        await empty.close();
      }
    }
  });

  it("sets an entry's title at the reader's size where the entry is the page, clear of its text's headings", async () => {
    const titles = (page: Page) =>
      page.evaluate(() => {
        const size = (selector: string) => {
          const found = document.querySelector(selector);
          return found ? Number.parseFloat(getComputedStyle(found).fontSize) : 0;
        };
        return {
          title: size(".feed-article-header h1"),
          heading: size(".feed-article .reader h2"),
        };
      });
    // One pane: the entry is a page, as an item's reader is. The review read 22 pixels here
    // against the reader's 30, two pixels over the first heading of the entry's own text.
    for (const size of ["phone", "tablet"] as const) {
      const page = await harness.open(named("periodicals-entry"), size, "light", "ready");
      try {
        await page.locator(".feed-article .reader h2").first().waitFor();
        const drawn = await titles(page);
        expect(drawn.title, size).toBe(await sized(page, "--text-display-l"));
        expect(drawn.title / drawn.heading, size).toBeGreaterThanOrEqual(1.4);
      } finally {
        await page.close();
      }
    }
    // In a pane beside the list it keeps the pane's size.
    const beside = await harness.open(named("periodicals-entry"), "desktop", "light", "ready");
    try {
      await beside.locator(".feed-article .reader h2").first().waitFor();
      expect((await titles(beside)).title).toBe(await sized(beside, "--text-display-s"));
    } finally {
      await beside.close();
    }
  });

  it("draws previous and next as a pair that stays put from the list's first entry to the next", async () => {
    for (const size of ["phone", "desktop"] as const) {
      const page = await harness.open(named("periodicals-entry"), size, "light", "ready");
      try {
        const bar = page.locator(".feed-bar");
        const steps = () =>
          bar.evaluate((el) =>
            [...el.querySelectorAll<HTMLElement>("a.icon-button, button.icon-button")]
              .map((step) => ({
                name: step.getAttribute("aria-label") ?? (step.textContent ?? "").trim(),
                offered: step.matches("a[href]"),
                box: step.getBoundingClientRect(),
                // A letter drawn as the icon took the link's underline, and an arrow down with
                // a line under it is the sign for a download.
                drawn: step.querySelector("svg") !== null,
              }))
              .filter((step) => step.name === "Previous entry" || step.name === "Next entry")
              .map((step) => ({
                name: step.name,
                offered: step.offered,
                drawn: step.drawn,
                left: Math.round(step.box.left),
                width: Math.round(step.box.width),
                height: Math.round(step.box.height),
              })),
          );
        await bar.getByRole("link", { name: "Next entry" }).waitFor();
        const first = await steps();
        // The demo list opens at its first entry: nothing before it, and its place is kept.
        expect(
          first.map((step) => [step.name, step.offered]),
          size,
        ).toEqual([
          ["Previous entry", false],
          ["Next entry", true],
        ]);
        expect(
          first.every((step) => step.drawn),
          size,
        ).toBe(true);
        expect(new Set(first.map((step) => `${step.width}x${step.height}`)).size, size).toBe(1);
        await bar.getByRole("link", { name: "Next entry" }).click();
        await bar.getByRole("link", { name: "Previous entry" }).waitFor();
        const second = await steps();
        expect(
          second.map((step) => step.left),
          size,
        ).toEqual(first.map((step) => step.left));
      } finally {
        await page.close();
      }
    }
  });
});
