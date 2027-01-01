// @vitest-environment node
/** What the design reviews measured of the shell and what every page shares: titles, focus, bars, menus, dialogs and notices (see `kit.ts`), kept from slipping back. */
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";
import { hasSignedOutState, markDone, SCREENS, TITLES } from "../../screens/harness.ts";
import { contrast, designHarness, named, over, parse, THEMES, token } from "./kit.ts";

const harness = designHarness(5195);

describe("the tab's title (#361)", () => {
  it("is given for every address the harness draws", () => {
    const drawn = new Set(SCREENS.filter((s) => !hasSignedOutState(s)).map((s) => s.path));
    expect([...drawn].filter((path) => !TITLES.some(([p]) => p === path))).toEqual([]);
  });

  it("names what is open, then its place, then the app", async () => {
    const wrong: string[] = [];
    const queue = [...TITLES];
    // A few pages at a time: each is one screen drawn once.
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          const [path, title] = next;
          const page = await harness.open(
            { name: path, path, states: ["ready"] },
            "desktop",
            "light",
            "ready",
          );
          try {
            const shown = await page.title();
            const right = typeof title === "string" ? shown === title : title.test(shown);
            if (!right) wrong.push(`${path}: "${shown}", expected ${title}`);
          } finally {
            await page.close();
          }
        }
      }),
    );
    expect(wrong).toEqual([]);
  });

  it("names the form on the card when signed out", async () => {
    for (const [name, title] of [
      ["sign-in", "Sign in · Ink & Wit"],
      ["register", "Join · Ink & Wit"],
      ["register-account", "Join · Ink & Wit"],
      ["recover", "Lost your passkey? · Ink & Wit"],
      ["sign-up", "Create an account · Ink & Wit"],
      ["confirm-email", "Confirm your e-mail address · Ink & Wit"],
    ] as const) {
      const page = await harness.open(named(name), "desktop", "light", "signed-out");
      try {
        expect(await page.title()).toBe(title);
      } finally {
        await page.close();
      }
    }
  });

  it("follows the page: a search names its words, and the next page drops the last one's name", async () => {
    const page = await harness.open(named("search"), "desktop", "light", "ready");
    try {
      expect(await page.title()).toBe("agent undo · Search · Ink & Wit");
      await page.locator(".sidebar").getByRole("link", { name: "Encyclopedia" }).click();
      await page.waitForFunction(() => document.title === "Encyclopedia · Ink & Wit");
      await page.getByRole("link", { name: "Agent scaffolding" }).first().click();
      await page.waitForFunction(
        () => document.title === "Agent scaffolding · Encyclopedia · Ink & Wit",
      );
      await page.goBack();
      await page.waitForFunction(() => document.title === "Encyclopedia · Ink & Wit");
    } finally {
      await page.close();
    }
  });
});

describe("the focus ring and placeholders (#373)", () => {
  /** The ring around the focused element, as painted. */
  const ring = (page: Page) =>
    page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const style = getComputedStyle(el);
      return {
        label: (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 30),
        colour: style.outlineColor,
        width: Number.parseFloat(style.outlineWidth),
        style: style.outlineStyle,
      };
    });

  it("is 3:1 or more against paper, raised paper and a tinted row", async () => {
    for (const theme of THEMES) {
      const page = await harness.open(named("library-reading"), "desktop", theme, "ready");
      try {
        // Tab from the top: the skip link, then the sidebar's controls. The sidebar is paper, and a
        // row under the pointer or an open menu is tinted (decision 1200).
        const paper = await token(page, "--paper");
        const tint = await token(page, "--tint");
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        for (let i = 0; i < 6; i++) {
          await page.keyboard.press("Tab");
          const on = await page.evaluate(
            () => !!document.activeElement?.closest(".sidebar, .skip-link"),
          );
          expect(on, `${theme}: Tab stop ${i + 1} is the skip link or in the sidebar`).toBe(true);
          const stop = await ring(page);
          expect(stop.style, `${theme}: ${stop.label}`).toBe("solid");
          expect(stop.width, `${theme}: ${stop.label}`).toBeGreaterThanOrEqual(3);
          for (const [surface, colour] of [
            ["paper", paper],
            ["a tinted row", tint],
          ] as const) {
            expect(
              contrast(parse(stop.colour), colour),
              `${theme}: the ring of "${stop.label}" (${stop.colour}) on ${surface}`,
            ).toBeGreaterThanOrEqual(3);
          }
        }
        // In the content the surfaces are paper and raised paper. The keyboard was used last, so
        // focus given from here shows its ring as a Tab would.
        await page.evaluate(() =>
          document.querySelector<HTMLElement>(".content a[href], .content button")?.focus(),
        );
        const stop = await ring(page);
        expect(stop.style, `${theme}: ${stop.label}`).toBe("solid");
        for (const name of ["--paper", "--paper-raised"]) {
          expect(
            contrast(parse(stop.colour), await token(page, name)),
            `${theme}: the ring of "${stop.label}" (${stop.colour}) on ${name}`,
          ).toBeGreaterThanOrEqual(3);
        }
      } finally {
        await page.close();
      }
    }
  });

  it("shows placeholders at 4.5:1 or more on their field", async () => {
    for (const theme of THEMES) {
      // The search box, and the Add dialog's field.
      for (const name of ["search", "add-dialog"]) {
        const page = await harness.open(named(name), "desktop", theme, "ready");
        try {
          const fields = await page.evaluate(() =>
            [...document.querySelectorAll<HTMLElement>("input[placeholder], textarea[placeholder]")]
              .filter((field) => field.getClientRects().length > 0)
              .map((field) => {
                const placeholder = getComputedStyle(field, "::placeholder");
                return {
                  text: field.getAttribute("placeholder") ?? "",
                  colour: placeholder.color,
                  opacity: Number.parseFloat(placeholder.opacity),
                  field: getComputedStyle(field).backgroundColor,
                };
              }),
          );
          expect(fields.length, `${name} has a field with a placeholder`).toBeGreaterThan(0);
          for (const field of fields) {
            const under = parse(field.field);
            const [r, g, b, a] = parse(field.colour);
            const shown = over([r, g, b, a * field.opacity], under);
            expect(
              contrast(shown, under),
              `${name}, ${theme}: placeholder "${field.text}"`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        } finally {
          await page.close();
        }
      }
    }
  });
});

describe("a fieldset draws nothing itself (#381)", () => {
  it("has no frame, fill or shadow in the dialogs, the comment box and the details", async () => {
    for (const name of [
      "periodicals-content",
      "encyclopedia-page",
      "library-add-to-collection",
      "reader-details",
      "search",
    ]) {
      for (const size of ["desktop", "phone"] as const) {
        const page = await harness.open(named(name), size, "light", "ready");
        try {
          const drawn = await page.evaluate(() =>
            [...document.querySelectorAll("fieldset")].map((fieldset) => {
              const style = getComputedStyle(fieldset);
              // A frame has sides; a hairline under a section of the details is not one.
              return {
                shadow: style.boxShadow,
                fill: style.backgroundColor,
                sides: `${style.borderLeftWidth} ${style.borderRightWidth}`,
              };
            }),
          );
          for (const fieldset of drawn) {
            expect(fieldset, `${name}, ${size}`).toEqual({
              shadow: "none",
              fill: "rgba(0, 0, 0, 0)",
              sides: "0px 0px",
            });
          }
        } finally {
          await page.close();
        }
      }
    }
  });

  it("is found on the screens that had a stray frame", async () => {
    for (const name of ["periodicals-content", "encyclopedia-page"]) {
      const page = await harness.open(named(name), "desktop", "light", "ready");
      try {
        expect(await page.locator("fieldset").count(), name).toBeGreaterThan(0);
      } finally {
        await page.close();
      }
    }
  });
});

describe("the phone gives its screen to the page (#360)", () => {
  const BARS = ".topbar, .tabbar, .reader-bar";

  /** How much of the window's height the phone's bars cover now. */
  function covered(page: Page): Promise<number> {
    return page.evaluate((bars) => {
      let sum = 0;
      for (const bar of document.querySelectorAll(bars)) {
        if (!bar.checkVisibility()) continue;
        const box = bar.getBoundingClientRect();
        sum += Math.max(0, Math.min(box.bottom, innerHeight) - Math.max(box.top, 0));
      }
      return Math.round(sum);
    }, BARS);
  }

  /** Scrolls as a reader does, with the wheel over the text. */
  async function scroll(page: Page, by: number) {
    await page.mouse.move(195, 420);
    await page.mouse.wheel(0, by);
  }

  const READING = ["reader-article", "periodicals-entry", "encyclopedia-page"];

  it("puts the bars away while a page for reading scrolls down, and back on the way up", async ({
    expect,
  }) => {
    for (const name of READING) {
      const page = await harness.open(named(name), "phone", "light", "ready");
      try {
        // At the top: the top bar, the page's toolbar on one row, and the tab bar.
        const atTop = await covered(page);
        expect(atTop, name).toBeGreaterThan(150);
        expect(atTop, name).toBeLessThan(180);
        await scroll(page, 700);
        await expect.poll(() => covered(page), { message: name }).toBeLessThan(60);
        expect(await page.evaluate(() => document.documentElement.dataset.bars), name).toBe("away");
        // A nudge up to read a line again leaves them away; a scroll up brings them back.
        await scroll(page, -20);
        await page.waitForTimeout(300);
        expect(await covered(page), name).toBeLessThan(60);
        await scroll(page, -80);
        await expect.poll(() => covered(page), { message: name }).toBe(atTop);
      } finally {
        await page.close();
      }
    }
  });

  it("brings them back at the page's end, and when focus enters one", async ({ expect }) => {
    const page = await harness.open(named("reader-article"), "phone", "light", "ready");
    try {
      const atTop = await covered(page);
      await scroll(page, 700);
      await expect.poll(() => covered(page)).toBeLessThan(60);
      await page.locator(".reader-bar a").first().focus();
      await expect.poll(() => covered(page)).toBe(atTop);
      await scroll(page, 300);
      await expect.poll(() => covered(page)).toBeLessThan(60);
      await scroll(page, 100_000);
      await expect.poll(() => covered(page)).toBe(atTop);
    } finally {
      await page.close();
    }
  });

  it("keeps them where the page moved by itself, on a list, and with a mouse", async () => {
    // A page that opens where the reader left off has scrolled, but not by the reader's hand.
    const opened = await harness.open(named("reader-article"), "phone", "light", "ready");
    try {
      const atTop = await covered(opened);
      await opened.evaluate(() => window.scrollTo(0, 900));
      await opened.waitForTimeout(300);
      expect(await covered(opened)).toBe(atTop);
    } finally {
      await opened.close();
    }
    const list = await harness.open(named("library-reading"), "phone", "light", "ready");
    try {
      const atTop = await covered(list);
      await scroll(list, 500);
      await list.waitForTimeout(300);
      expect(await covered(list)).toBe(atTop);
    } finally {
      await list.close();
    }
    const desktop = await harness.open(named("reader-article"), "desktop", "light", "ready");
    try {
      await desktop.mouse.move(800, 420);
      await desktop.mouse.wheel(0, 700);
      await desktop.waitForTimeout(300);
      const bar = await desktop.locator(".reader-bar").boundingBox();
      expect(bar?.y).toBe(0);
    } finally {
      await desktop.close();
    }
  });

  it("keeps an entry's toolbar on one row, with the rest behind More", async ({ expect }) => {
    const page = await harness.open(named("periodicals-entry"), "phone", "light", "ready");
    try {
      const bar = page.locator(".feed-bar");
      expect((await bar.boundingBox())?.height).toBeLessThan(60);
      await expect.poll(() => bar.getByRole("button", { name: "Save" }).isVisible()).toBe(true);
      await bar.getByRole("button", { name: "More for this entry" }).click();
      const menu = bar.locator(".menu-items");
      for (const item of ["Mark as unread", "Open original"]) {
        expect(await menu.getByText(item, { exact: true }).isVisible(), item).toBe(true);
      }
    } finally {
      await page.close();
    }
    // Where there is room (an upright tablet) the toolbar shows everything, still on one row.
    const tablet = await harness.open(named("periodicals-entry"), "tablet", "light", "ready");
    try {
      const bar = tablet.locator(".feed-bar");
      expect((await bar.boundingBox())?.height).toBeLessThan(60);
      expect(await bar.getByRole("button", { name: "Mark as unread" }).isVisible()).toBe(true);
      expect(await bar.getByRole("button", { name: "More for this entry" }).count()).toBe(0);
    } finally {
      await tablet.close();
    }
    // A saved entry's row says where the item is, which the reader's measure has no room for
    // beside the rest (618 pixels in 570, #385): it folds, and stays one row.
    const saved = await harness.open(
      { name: "periodicals-saved", path: "/periodicals/entries/en3?view=all", states: ["ready"] },
      "tablet",
      "light",
      "ready",
    );
    try {
      const bar = saved.locator(".feed-bar");
      await bar.getByText("Saved", { exact: true }).waitFor();
      expect((await bar.boundingBox())?.height).toBeLessThan(60);
      expect(await bar.getByRole("button", { name: "More for this entry" }).count()).toBe(1);
    } finally {
      await saved.close();
    }
  });

  it("starts the Library's list and the Bulletin's cards in the first 300 pixels", async () => {
    for (const [name, first, title] of [
      ["library-reading", ".lib-rows > li", "Reading"],
      ["bulletin", ".card", "Bulletin"],
    ] as const) {
      const page = await harness.open(named(name), "phone", "light", "ready");
      try {
        const box = await page.locator(first).first().boundingBox();
        expect(box?.y, name).toBeLessThan(300);
        // The tab bar names the place; the title is still said to a screen reader.
        const heading = page.getByRole("heading", { level: 1, name: title });
        expect(await heading.count(), name).toBe(1);
        expect((await heading.boundingBox())?.height, name).toBeLessThanOrEqual(1);
      } finally {
        await page.close();
      }
      // With a sidebar that names nothing but icons, or names in full, the title is drawn.
      const wide = await harness.open(named(name), "tablet", "light", "ready");
      try {
        const heading = wide.getByRole("heading", { level: 1, name: title });
        expect((await heading.boundingBox())?.height, name).toBeGreaterThan(24);
      } finally {
        await wide.close();
      }
    }
  });
});

describe("notices have one place (#374)", () => {
  /** Where the first row starts on the page, however far the page is scrolled. */
  const firstRow = (page: Page) =>
    page.evaluate(() => {
      const row = document.querySelector(".lib-rows > li") as Element;
      return Math.round(row.getBoundingClientRect().top + scrollY);
    });

  it("shows Undo on screen for a row marked Done while scrolled down, and moves nothing", async ({
    expect,
  }) => {
    for (const size of ["desktop", "phone", "tablet"] as const) {
      const page = await harness.open(named("library-reading"), size, "light", "ready");
      try {
        // A low window, so the list is longer than it, and down the list, where a notice above
        // the list would be out of sight.
        const window = page.viewportSize() as { width: number; height: number };
        await page.setViewportSize({ width: window.width, height: 520 });
        await page.evaluate(() => scrollBy(0, 240));
        await expect
          .poll(() => page.evaluate(() => scrollY), { message: size })
          .toBeGreaterThan(100);
        const before = { row: await firstRow(page), scrolled: await page.evaluate(() => scrollY) };
        await markDone(page, 3);
        const notice = page.locator(".notice-card");
        await notice.waitFor();
        expect(await notice.getByRole("button", { name: "Undo" }).count(), size).toBe(1);
        expect(await firstRow(page), size).toBe(before.row);
        expect(await page.evaluate(() => scrollY), size).toBe(before.scrolled);
        const at = await page.evaluate(() => {
          const box = (selector: string) => {
            const el = [...document.querySelectorAll(selector)].find((e) => e.checkVisibility());
            return el?.getBoundingClientRect() ?? null;
          };
          const card = box(".notice-card") as DOMRect;
          const tabs = box(".tabbar");
          const title = box(".content .view-tabs");
          return {
            top: card.top,
            bottom: card.bottom,
            left: Math.round(card.left),
            right: card.right,
            // The page's left edge (decision 795), which the Library's tabs start at.
            edge: title ? Math.round(title.left) : null,
            floor: tabs ? tabs.top : innerHeight,
            width: innerWidth,
          };
        });
        expect(at.top, size).toBeGreaterThanOrEqual(0);
        expect(at.bottom, size).toBeLessThanOrEqual(at.floor);
        expect(at.right, size).toBeLessThanOrEqual(at.width);
        // Beside a sidebar it starts where the page does; a phone gives it the screen's width.
        if (size !== "phone") expect(at.left, size).toBe(at.edge);
        // The keyboard reaches it from anywhere on the page: z undoes, and the notice goes.
        await page.keyboard.press("z");
        await expect.poll(() => notice.count(), { message: size }).toBe(0);
        expect(await page.evaluate(() => scrollY), size).toBe(before.scrolled);
      } finally {
        await page.close();
      }
    }
  });
});

describe("the keyboard keeps its place (#861, #862, #865)", () => {
  const focused = (page: Page) =>
    page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      return el.id || (el.getAttribute("aria-label") ?? el.textContent ?? "").trim();
    });
  const inMain = (page: Page) =>
    page.evaluate(() => document.activeElement?.parentElement?.closest("#content") !== null);

  it("is on the new page after a link is followed, and the page is named", async ({ expect }) => {
    const page = await harness.open(named("library-reading"), "desktop", "light", "ready");
    try {
      const said = page.getByRole("status", { name: "Where you are" });
      expect(await said.textContent()).toBe("");
      await page
        .locator(".sidebar")
        .getByRole("link", { name: "Collections", exact: true })
        .focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => focused(page)).toBe("content");
      await expect.poll(() => said.textContent()).toBe("Collections");
      await page.keyboard.press("Tab");
      expect(await inMain(page)).toBe(true);
      // A row goes with its page, and Back does the same.
      await page.goBack();
      await expect.poll(() => said.textContent()).toBe("Reading");
      await expect.poll(() => focused(page)).toBe("content");
      const row = page.locator("a.item-title").first();
      const title = (await row.textContent())?.trim();
      await row.press("Enter");
      // The item names its page once it was read, which a busy machine takes longer over.
      await expect.poll(() => said.textContent(), { timeout: 15_000 }).toContain(title);
      await expect.poll(() => focused(page)).toBe("content");
      await page.keyboard.press("Tab");
      expect(await inMain(page)).toBe(true);
    } finally {
      await page.close();
    }
  });

  it("stays on an entry chosen in Feeds and on a part of Membership", async ({ expect }) => {
    for (const [name, link] of [
      ["periodicals", "a[href*='/periodicals/'][href*='entr']"],
      ["membership", ".settings-contents a[href*='section=account']"],
    ] as const) {
      const page = await harness.open(named(name), "desktop", "light", "ready");
      try {
        const before = page.url();
        await page.locator(link).first().focus();
        const here = await focused(page);
        await page.keyboard.press("Enter");
        await expect.poll(() => page.url()).not.toBe(before);
        await page.waitForTimeout(400);
        // Opened, an entry is read: its row no longer says "Unread".
        expect(here, name).toContain(await focused(page));
      } finally {
        await page.close();
      }
    }
  });

  it("stays in More's sheet, and in an item's details as a sheet", async ({ expect }) => {
    const phone = await harness.open(named("library-reading"), "phone", "light", "ready");
    try {
      const more = phone.getByRole("button", { name: "More", exact: true });
      await more.click();
      // The page is out of reach, and the notices beside it are not.
      const behind = phone.locator("#content > :not(.notices-anchor)").first();
      expect(await behind.getAttribute("inert")).toBe("");
      expect(await phone.locator("[inert] .notices, .notices[inert]").count()).toBe(0);
      await phone.keyboard.press("Escape");
      expect(await behind.getAttribute("inert")).toBeNull();
      expect(await focused(phone)).toBe("More");
      // The scrim beside the sheet still closes it.
      await more.click();
      await phone.mouse.click(195, 80);
      await expect.poll(() => more.getAttribute("aria-expanded")).toBe("false");
      // With the account menu open in the sheet, Escape closes the menu alone.
      await more.click();
      await phone.locator(".account-button").press("Enter");
      await expect.poll(() => focused(phone)).toBe("Membership");
      await phone.keyboard.press("Escape");
      expect(await phone.locator(".account-menu").count()).toBe(0);
      expect(await more.getAttribute("aria-expanded")).toBe("true");
    } finally {
      await phone.close();
    }
    const tablet = await harness.open(named("reader-article"), "tablet", "light", "ready");
    try {
      const details = tablet.getByRole("button", { name: "Details", exact: true });
      await details.click();
      const text = tablet.locator(".reader-main");
      expect(await text.getAttribute("inert")).toBe("");
      expect(await tablet.locator("#item-rail").getAttribute("inert")).toBeNull();
      // A press on the text beside it puts it away, as before.
      await tablet.mouse.click(200, 700);
      await expect.poll(() => text.getAttribute("inert")).toBeNull();
      expect(await details.getAttribute("aria-expanded")).toBe("false");
      // Wide enough for a column, nothing is behind it.
      await details.click();
      await tablet.setViewportSize({ width: 1400, height: 900 });
      await expect.poll(() => text.getAttribute("inert")).toBeNull();
    } finally {
      await tablet.close();
    }
  });
});

describe("a dialog holds the page still, and a click beside it closes it (#379)", () => {
  it("does not scroll the page behind the Add dialog, and closes on a click on the dimmed page", async ({
    expect,
  }) => {
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("library-reading"), size, "light", "ready");
      try {
        // A window short enough for the Library to scroll.
        await page.setViewportSize({ width: page.viewportSize()?.width ?? 1440, height: 520 });
        await page.evaluate(() => window.scrollTo(0, 150));
        const scrolled = () => page.evaluate(() => Math.round(window.scrollY));
        expect(await scrolled(), size).toBe(150);
        await page.keyboard.press("n");
        const dialog = page.getByRole("dialog", { name: "Add to your Library" });
        await dialog.waitFor();
        // The corner of the window is the dimmed page: the review's wheel there moved the
        // Library 67 pixels under the dialog.
        expect(await page.evaluate(() => document.elementFromPoint(12, 12)?.className), size).toBe(
          "dialog-backdrop",
        );
        await page.mouse.move(12, 12);
        await page.mouse.wheel(0, 400);
        await page.waitForTimeout(200);
        expect(await scrolled(), size).toBe(150);
        await page.mouse.click(12, 12);
        await dialog.waitFor({ state: "detached" });
        // The page is where it was, and scrolls again (the wheel over the list, not the sidebar).
        expect(await scrolled(), size).toBe(150);
        await page.mouse.move((page.viewportSize()?.width ?? 1440) / 2, 300);
        await page.mouse.wheel(0, 100);
        await expect.poll(scrolled, { timeout: 5_000 }).toBeGreaterThan(150);
      } finally {
        await page.close();
      }
    }
  });

  it("closes a dialog that asks something on a click on the dimmed page", async () => {
    const page = await harness.open(named("periodicals-unsubscribe"), "desktop", "light", "ready");
    try {
      const dialog = page.getByRole("dialog", { name: /^Unsubscribe from/ });
      await dialog.waitFor();
      // A click in the dialog is the dialog's own.
      await dialog.getByRole("heading").click();
      expect(await dialog.count()).toBe(1);
      await page.mouse.click(12, 12);
      await dialog.waitFor({ state: "detached" });
    } finally {
      await page.close();
    }
  });
});

describe("what opens from the account menu is in sight (#469)", () => {
  it("asks at sign-out in the page's own ink, outside the sidebar", async () => {
    for (const size of ["desktop", "phone"] as const) {
      for (const theme of ["light", "dark"] as const) {
        const page = await harness.open(named("sign-out-waiting"), size, theme, "ready");
        try {
          const dialog = page.getByRole("dialog", { name: "2 changes have not been sent" });
          const drawn = await dialog.evaluate((el) => ({
            // It is a card of the page's, whatever the sidebar is printed on.
            inSidebar: el.closest(".sidebar") !== null,
            card: getComputedStyle(el).backgroundColor,
            title: getComputedStyle(el.querySelector("h2") as Element).color,
            words: getComputedStyle(el.querySelector("p") as Element).color,
            close: getComputedStyle(el.querySelector(".icon-button") as Element).color,
            ring: getComputedStyle(el).getPropertyValue("--focus").trim(),
            page: getComputedStyle(document.documentElement).getPropertyValue("--focus").trim(),
          }));
          const where = `${size} ${theme}`;
          expect(drawn.inSidebar, where).toBe(false);
          const ink = await token(page, "--ink");
          expect(parse(drawn.title), where).toEqual(ink);
          expect(parse(drawn.words), where).toEqual(ink);
          expect(parse(drawn.close), where).not.toEqual(parse(drawn.card));
          // The focus ring is the page's.
          expect(drawn.ring, where).toBe(drawn.page);
          // The dimmed page is under it, a notice at its foot too.
          const covered = await page.evaluate(() => {
            const notice = document.querySelector(".notice-card");
            if (!notice) return null;
            const box = notice.getBoundingClientRect();
            const top = document.elementFromPoint(box.left + box.width / 2, box.top + 12);
            return top ? notice.contains(top) : null;
          });
          expect(covered, where).toBe(false);
        } finally {
          await page.close();
        }
      }
    }
  });

  it("keeps Sign out in reach while a notice stays at the foot of the window", async ({
    expect,
  }) => {
    // A change the API refused is said in a notice that stays until it is closed. On a phone it
    // stood over the last rows of More's sheet, and on an upright tablet over the account menu
    // that opens beside the rail: Sign out was under it on both.
    for (const size of ["phone", "tablet", "desktop"] as const) {
      const page = await harness.open(named("outbox-refused"), size, "light", "ready");
      try {
        const more = page.getByRole("button", { name: "More", exact: true });
        if (await more.isVisible()) await more.click();
        await page.locator(".account-button").click();
        const out = page.getByRole("button", { name: "Sign out" });
        await out.waitFor();
        // The sheet slides in: measured once it stands still.
        await expect
          .poll(async () => {
            const first = await out.boundingBox();
            await page.waitForTimeout(120);
            const second = await out.boundingBox();
            return first && second ? Math.abs(first.y - second.y) : 99;
          })
          .toBe(0);
        const hit = await out.evaluate((button) => {
          const box = button.getBoundingClientRect();
          const points = [0.15, 0.5, 0.85].map((share) =>
            document.elementFromPoint(box.left + box.width * share, box.top + box.height / 2),
          );
          return points.map((top) => (top ? button.contains(top) : false));
        });
        expect(hit, size).toEqual([true, true, true]);
        // The notice is still there for when the menu closes.
        expect(await page.locator(".outbox-notice").count(), size).toBe(1);
      } finally {
        await page.close();
      }
    }
  });
});

describe("the phone's tab bar says where something is new (#378)", () => {
  it("marks Feeds and the Librarian with a dot that stands out from the bar", async () => {
    for (const theme of THEMES) {
      const page = await harness.open(named("library-reading"), "phone", theme, "ready");
      try {
        const dots = await page.evaluate(() =>
          [...document.querySelectorAll(".tabbar a")].map((tab) => {
            const dot = tab.querySelector(".tab-dot");
            const box = dot?.getBoundingClientRect();
            return {
              tab: tab.getAttribute("href"),
              size: box ? Math.round(Math.min(box.width, box.height)) : 0,
              ring: dot ? getComputedStyle(dot).borderTopColor : null,
              bar: getComputedStyle(document.querySelector(".tabbar") as Element).backgroundColor,
            };
          }),
        );
        // The demo library has unread entries and new cards, and nothing to say about the rest.
        expect(dots.filter((d) => d.size > 0).map((d) => d.tab)).toEqual([
          "/periodicals",
          "/bulletin",
        ]);
        for (const dot of dots.filter((d) => d.ring)) {
          expect(dot.size, theme).toBeGreaterThanOrEqual(8);
          expect(contrast(parse(dot.ring as string), parse(dot.bar)), theme).toBeGreaterThanOrEqual(
            3,
          );
        }
        const link = page.locator('.tabbar a[href="/periodicals"]');
        expect(await link.textContent()).toMatch(/^Feeds, \d+ unread$/);
      } finally {
        await page.close();
      }
    }
  });

  it("offers Retry on a failed row at every size, with room for a finger", async () => {
    for (const size of ["phone", "desktop"] as const) {
      const page = await harness.open(named("library-all"), size, "light", "ready");
      try {
        const retry = page.getByRole("button", { name: /^Retry: / });
        await retry.scrollIntoViewIfNeeded();
        expect(await retry.isVisible(), size).toBe(true);
        // The row is named by its address, not by a link with its scheme.
        expect(await retry.getAttribute("aria-label"), size).toBe(
          "Retry: paywalled.example/2026/the-end-of-search",
        );
      } finally {
        await page.close();
      }
    }
  });
});
