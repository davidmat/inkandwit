// @vitest-environment node
/**
 * What the design and UX review of December 2026 measured (#356), kept from slipping back. Each
 * test draws screens of the screens harness in Chromium and measures what the owner sees: the
 * colours as painted, where a menu lands, what the tab is called. axe (`a11y.test.ts`) checks
 * text contrast; it does not measure a bar against its track, a focus ring against the surface
 * behind it, or a placeholder.
 */
import { readFileSync } from "node:fs";
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  hasSignedOutState,
  markDone,
  SCREENS,
  type Screen,
  startHarness,
} from "../screens/harness.ts";

// A test that walks every screen at two sizes shares the runner with the other harness tests.
vi.setConfig({ testTimeout: 300_000 });

let harness: Awaited<ReturnType<typeof startHarness>>;

beforeAll(async () => {
  harness = await startHarness(5195);
}, 120_000);

afterAll(async () => {
  await harness?.close();
});

const THEMES = ["light", "dark"] as const;

function named(name: string): Screen {
  const screen = SCREENS.find((s) => s.name === name);
  if (!screen) throw new Error(`No screen named ${name}`);
  return screen;
}

type Rgba = [number, number, number, number];

/** A computed colour, `rgb(r, g, b)` or `rgba(r, g, b, a)`, as numbers. */
function parse(colour: string): Rgba {
  const parts = colour.match(/[\d.]+/g)?.map(Number);
  if (!colour.startsWith("rgb") || !parts || parts.length < 3)
    throw new Error(`Not an rgb colour: ${colour}`);
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
}

/** `top` printed over `under`, by its alpha. */
function over(top: Rgba, under: Rgba): Rgba {
  const mix = (i: 0 | 1 | 2) => top[i] * top[3] + under[i] * (1 - top[3]);
  return [mix(0), mix(1), mix(2), 1];
}

/** WCAG's contrast ratio between two opaque colours. */
function contrast(a: Rgba, b: Rgba): number {
  const luminance = ([r, g, b]: Rgba) => {
    const linear = (v: number) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/** A token's colour as the page resolves it, such as `--paper`. */
async function token(page: Page, name: string): Promise<Rgba> {
  return parse(
    await page.evaluate((property) => {
      const probe = document.createElement("i");
      probe.style.color = `var(${property})`;
      document.body.append(probe);
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return colour;
    }, name),
  );
}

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

describe("the tab's title (#361)", () => {
  /** The title each address of the harness gets; a name comes from the demo data. */
  const TITLES: [path: string, title: string | RegExp][] = [
    ["/", "Reading · Ink & Wit"],
    ["/reference", "Reference · Ink & Wit"],
    ["/?shelf=stacks", "Archive · Reading · Ink & Wit"],
    ["/?shelf=all", "All · Reading · Ink & Wit"],
    ["/share", "Library · Ink & Wit"],
    ["/items/a1", "The bitter lesson, revisited · Library · Ink & Wit"],
    ["/items/v1", "Building durable agents on Workers · Library · Ink & Wit"],
    ["/items/mm1", "How a riso print is made · Library · Ink & Wit"],
    ["/items/mm2", "How a page reaches the press · Library · Ink & Wit"],
    // No title was found for it: the reader's heading is the site's name.
    ["/items/f1", /^[^·]+ · Library · Ink & Wit$/],
    [
      "/items/a2",
      "Local-first software: you own your data, in spite of the cloud · Library · Ink & Wit",
    ],
    ["/encyclopedia", "Encyclopedia · Ink & Wit"],
    ["/encyclopedia?kind=concept", "Encyclopedia · Ink & Wit"],
    ["/encyclopedia?find=agent", "Encyclopedia · Ink & Wit"],
    ["/encyclopedia?find=zebra", "Encyclopedia · Ink & Wit"],
    ["/encyclopedia/pg1", "Agent scaffolding · Encyclopedia · Ink & Wit"],
    ["/encyclopedia/pg2", "AI agents · Encyclopedia · Ink & Wit"],
    ["/collections", "Collections · Ink & Wit"],
    ["/collections/c1", "Agent design · Collections · Ink & Wit"],
    ["/collections/c3", "Home renovation · Collections · Ink & Wit"],
    ["/chat", "Chat · Ink & Wit"],
    ["/bulletin", "Bulletin · Ink & Wit"],
    ["/bulletin?history=true", "Bulletin · Ink & Wit"],
    ["/desk", "Writing desk · Ink & Wit"],
    ["/desk/drafts/dr1", "Software that leaves you alone · Writing desk · Ink & Wit"],
    ["/search", "Search · Ink & Wit"],
    ["/periodicals", "Feeds · Ink & Wit"],
    ["/periodicals?view=all", "Feeds · Ink & Wit"],
    ["/periodicals/folders/Engineering?view=all", "Engineering · Feeds · Ink & Wit"],
    ["/periodicals/sources/src2?view=unread", "Ink & Switch · Feeds · Ink & Wit"],
    [
      "/periodicals/entries/en1?view=unread",
      "Prompt injection is still unsolved · Feeds · Ink & Wit",
    ],
    ["/periodicals/entries/en5?view=all", "How the brain keeps time · Feeds · Ink & Wit"],
    ["/periodicals/entries/en4?view=all", /^[^·]+ · Feeds · Ink & Wit$/],
    ["/periodicals/entries/en6?view=all", /^[^·]+ · Feeds · Ink & Wit$/],
    ["/periodicals/entries/en9?view=all", /^[^·]+ · Feeds · Ink & Wit$/],
    ["/membership", "Membership · Ink & Wit"],
    ["/membership?section=librarian", "The Librarian · Membership · Ink & Wit"],
    ["/membership?section=about-you", "About you · Membership · Ink & Wit"],
    ["/membership?section=publicist", "The Publicist · Membership · Ink & Wit"],
    ["/membership?section=runs", "The Librarian's runs · Membership · Ink & Wit"],
    ["/membership?section=invitations", "Invitations · Membership · Ink & Wit"],
    ["/membership?section=connections", "Extension and assistants · Membership · Ink & Wit"],
    ["/membership?section=data", "Your data · Membership · Ink & Wit"],
    ["/membership?section=account", "Account · Membership · Ink & Wit"],
    ["/membership?section=device", "This device · Membership · Ink & Wit"],
    // Nothing is at the address, and the page says so (decision 906).
    ["/nowhere", "Nothing here · Ink & Wit"],
    // The place is known from the address before anything is known of the item.
    ["/items/none", "Library · Ink & Wit"],
    ["/activity", "Activity · Ink & Wit"],
    ["/deleted", "Deleted · Ink & Wit"],
    [
      `/confirm?continue=${encodeURIComponent("https://api.screens.test/admin-sign-in?state=abcdefghijklmnop0123")}`,
      "Confirm it is you · Ink & Wit",
    ],
    ["/confirm-email#token=demo", "Confirm your e-mail address · Ink & Wit"],
    ["/recover", "Lost your passkey? · Ink & Wit"],
    ["/sign-up", "Create an account · Ink & Wit"],
    [
      `/sign-up?continue=${encodeURIComponent("https://api.screens.test/app-sign-in?challenge=c&state=s")}`,
      "Create an account · Ink & Wit",
    ],
  ];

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

describe("a row's More menu on a phone (#370)", () => {
  /** Where the open menu's items are, and whether a tap at each one's middle reaches it. */
  const measure = (page: Page) =>
    page.evaluate(() => {
      const edge = (selector: string, side: "top" | "bottom") =>
        document.querySelector(selector)?.getBoundingClientRect()[side] ?? null;
      const menu = document.querySelector(".menu-items");
      return {
        side: menu?.getAttribute("data-side") ?? null,
        clearTop: edge(".topbar", "bottom") ?? 0,
        clearBottom: edge(".tabbar", "top") ?? window.innerHeight,
        items: [...(menu?.querySelectorAll("button, a") ?? [])].map((item) => {
          const box = item.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return {
            label: (item.textContent ?? "").trim(),
            top: box.top,
            bottom: box.bottom,
            reached: hit === item || item.contains(hit),
          };
        }),
      };
    });

  it("opens upward on the last row, with every item in reach above the tab bar", async () => {
    const page = await harness.open(named("library-reading"), "phone", "light", "ready");
    try {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page
        .getByRole("button", { name: /^More for / })
        .last()
        .click();
      await page.locator(".menu-items").waitFor();
      const menu = await measure(page);
      expect(menu.side).toBe("above");
      expect(menu.items.length).toBeGreaterThan(2);
      for (const item of menu.items) {
        expect(item.top, `${item.label} is under the top bar`).toBeGreaterThanOrEqual(
          menu.clearTop,
        );
        expect(item.bottom, `${item.label} is above the tab bar`).toBeLessThanOrEqual(
          menu.clearBottom,
        );
        expect(item.reached, `${item.label} can be tapped`).toBe(true);
      }
    } finally {
      await page.close();
    }
  });

  it("still opens downward where there is room", async () => {
    const page = await harness.open(named("library-reading"), "phone", "light", "ready");
    try {
      await page
        .getByRole("button", { name: /^More for / })
        .first()
        .click();
      await page.locator(".menu-items").waitFor();
      const menu = await measure(page);
      expect(menu.side).toBe("below");
      for (const item of menu.items) expect(item.reached, `${item.label} can be tapped`).toBe(true);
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

  it("puts the bars away while a page for reading scrolls down, and back on the way up", async () => {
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

  it("brings them back at the page's end, and when focus enters one", async () => {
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

  it("keeps an entry's toolbar on one row, with the rest behind More", async () => {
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

describe("Up next says why (#365)", () => {
  it("shows each reason whole on a phone's card, and never repeats one", async () => {
    // The demo's reasons are the sentences the API writes (`score()` in apps/api/src/review.ts),
    // so one that grew past a card's two lines would be cut here as it would be in use.
    for (const size of ["phone", "tablet"] as const) {
      const page = await harness.open(named("library-reading"), size, "light", "ready");
      try {
        const reasons = await page.evaluate(() =>
          [...document.querySelectorAll(".up-next-list small.meta")].map((reason) => ({
            text: reason.textContent ?? "",
            cut: reason.scrollHeight > reason.clientHeight + 1,
          })),
        );
        expect(reasons.length, size).toBeGreaterThan(2);
        expect(
          reasons.filter((reason) => reason.cut).map((reason) => reason.text),
          size,
        ).toEqual([]);
        expect(new Set(reasons.map((reason) => reason.text)).size, size).toBe(reasons.length);
      } finally {
        await page.close();
      }
    }
  });
});

describe("an Encyclopedia page keeps the member's own in reach (#366)", () => {
  // The harness's Topic page: forty items filed under it, and thirty sources in eight items.
  it("puts the comment box straight under the text, whatever the Topic holds", async () => {
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("encyclopedia-topic"), size, "light", "ready");
      try {
        const at = await page.evaluate(() => {
          const box = (selector: string) =>
            (document.querySelector(selector) as Element).getBoundingClientRect();
          return {
            cited: new Set(
              [...document.querySelectorAll(".page-body sup.cite")].map((mark) => mark.textContent),
            ).size,
            all: document.querySelector(".topic-items > button")?.textContent,
            text: box(".page-body").bottom,
            form: box('form[aria-label="New comment"]').top,
            items: box(".topic-items").top,
            screen: window.innerHeight,
          };
        });
        expect(at.cited, size).toBe(30);
        expect(at.all, size).toBe("Show all 40");
        // "Within one screen of the end of the text": it is the next thing after it.
        expect(at.form - at.text, size).toBeGreaterThanOrEqual(0);
        expect(at.form - at.text, size).toBeLessThan(80);
        expect(at.items, size).toBeGreaterThan(at.form);
      } finally {
        await page.close();
      }
    }
  });

  it("shows Your notes in the rail without scrolling it, and each source once", async () => {
    const page = await harness.open(named("encyclopedia-topic"), "desktop", "light", "ready");
    try {
      const rail = await page.evaluate(() => {
        const aside = document.querySelector(".reader-rail") as HTMLElement;
        const notes = aside.querySelector('[aria-label="Your notes"]') as HTMLElement;
        const titles = [...aside.querySelectorAll(".source-title")].map((t) => t.textContent);
        return {
          scrolled: aside.scrollTop,
          top: aside.getBoundingClientRect().top,
          // What of the rail is on the screen before anything is scrolled.
          bottom: Math.min(aside.getBoundingClientRect().bottom, window.innerHeight),
          notes: notes.getBoundingClientRect().top,
          notesEnd: notes.getBoundingClientRect().bottom,
          written: notes.querySelectorAll(".note-body").length,
          sections: [...aside.children].map((child) => child.getAttribute("aria-label")),
          titles,
          passages: aside.querySelectorAll(".source-groups details li").length,
          open: aside.querySelectorAll(".source-groups details[open]").length,
        };
      });
      expect(rail.scrolled).toBe(0);
      expect(rail.written).toBe(2);
      expect(rail.notes).toBeGreaterThanOrEqual(rail.top);
      expect(rail.notesEnd).toBeLessThanOrEqual(rail.bottom);
      expect(rail.sections.slice(0, 4)).toEqual([
        "Related pages",
        "Your notes",
        "Comments",
        "Sources",
      ]);
      // Thirty sources in eight items: eight entries, the passages folded under their count.
      expect(rail.titles).toHaveLength(8);
      expect(new Set(rail.titles).size).toBe(8);
      expect(rail.passages).toBe(22);
      expect(rail.open).toBe(0);
    } finally {
      await page.close();
    }
  });
});

describe("the Bulletin quiets down (#367)", () => {
  // The harness's board is a second visit: its two newest cards are new, the others were seen.
  const board = (page: Page) =>
    page.evaluate(() => {
      const cards = [...document.querySelectorAll(".bulletin-board > .bulletin-card")];
      return {
        cards: cards.length,
        framed: cards
          .map((card, i) => ({ i, style: getComputedStyle(card) }))
          .filter(
            ({ style }) =>
              Number.parseFloat(style.borderLeftWidth) > 0 ||
              Number.parseFloat(style.borderTopWidth) > 1,
          )
          .map(({ i }) => i),
        offsets: cards.filter((card) => getComputedStyle(card).boxShadow !== "none").length,
        dots: cards.map((card) => card.querySelector(".new-dot") !== null),
        filled: cards.map(
          (card) => [...card.querySelectorAll("button.primary")].map((b) => b.textContent)[0],
        ),
      };
    });

  it("frames the newest card alone, and counts a card as new only until the board has shown it", async () => {
    const page = await harness.open(named("bulletin"), "desktop", "light", "ready");
    try {
      const badge = page.locator('.sidebar a.sub[href="/bulletin"]');
      expect((await badge.textContent())?.replace(/\s+/g, " ").trim()).toBe("Bulletin 2 new");
      // One list on hairlines; the review counted a frame for each of 11 cards.
      const first = await board(page);
      expect(first.cards).toBe(5);
      expect(first.framed).toEqual([0]);
      expect(first.offsets).toBe(1);
      expect(first.dots).toEqual([true, true, false, false, false]);
      // A filled button decides something; Noted only says a card was read.
      expect(first.filled).toEqual([
        undefined,
        "Show the answer",
        undefined,
        "Accept",
        "Add to the Collection",
      ]);
      // The board showed its new cards for a moment: the sidebar counts none, and the board
      // keeps its dots while it is being read.
      await expect
        .poll(async () => (await badge.textContent())?.trim(), { timeout: 10_000 })
        .toBe("Bulletin");
      expect((await board(page)).dots).toEqual(first.dots);
      // The next reading of the board has nothing new, and so nothing framed.
      await page.getByRole("link", { name: "History" }).click();
      await page.locator(".bulletin-card[data-outcome]").first().waitFor();
      const past = await board(page);
      expect(past.framed).toEqual([]);
      await page.getByRole("link", { name: "Board", exact: true }).click();
      await page.locator('.bulletin-card[data-state="seen"]').first().waitFor();
      const second = await board(page);
      expect(second.cards).toBe(5);
      expect(second.dots).toEqual([false, false, false, false, false]);
      expect(second.framed).toEqual([]);
      expect(second.offsets).toBe(0);
    } finally {
      await page.close();
    }
  });

  it("keeps a card's two quiet words together where its actions wrap on a phone", async () => {
    const page = await harness.open(named("bulletin"), "phone", "light", "ready");
    try {
      const exits = await page.evaluate(() =>
        [...document.querySelectorAll(".bulletin-board .card-exits")].map((exits) => {
          const words = [...exits.children].map((word) => word.getBoundingClientRect());
          const row = (exits.parentElement as Element).getBoundingClientRect();
          const style = getComputedStyle(exits.parentElement as Element);
          return {
            words: words.length,
            tops: new Set(words.map((word) => Math.round(word.top))).size,
            // The words end where the card's text ends, give or take a word's own padding.
            gap: Math.round(
              row.right - Number.parseFloat(style.paddingRight) - (words.at(-1)?.right ?? 0),
            ),
          };
        }),
      );
      expect(exits.map((e) => e.words)).toEqual([1, 2, 1, 2, 2]);
      for (const e of exits) {
        expect(e.tops, "Discuss and Dismiss are on one line").toBe(1);
        expect(Math.abs(e.gap), "at the end of the row").toBeLessThanOrEqual(6);
      }
    } finally {
      await page.close();
    }
  });
});

describe("the activity log is read by day and by place (#369)", () => {
  // The harness's log is three days: a morning's ten revisions of one page around an item's
  // change, then yesterday and the day before.
  const log = (page: Page) =>
    page.evaluate(() =>
      [...document.querySelectorAll(".activity-day")].map((day) => ({
        label: day.querySelector(".day-label")?.textContent,
        rows: [...day.querySelectorAll(":scope > .activity-rows > .activity-row")].map(
          (row) => row.querySelector(".activity-summary")?.textContent,
        ),
      })),
    );

  it("takes one row for a day's ten revisions of one page, and finds an item's change by its place", async () => {
    const page = await harness.open(named("activity"), "desktop", "light", "ready");
    try {
      // The review found a row for each revision: the first 50 rows were almost all upkeep.
      const all = await log(page);
      expect(all.map((day) => day.label)).toEqual(["Today", "Yesterday", "Monday, December 7"]);
      expect(all.map((day) => day.rows.length)).toEqual([4, 3, 2]);
      expect(all[0]?.rows.filter((row) => row === "Revised “Agent scaffolding”")).toHaveLength(1);
      const fold = page.locator(".activity-fold");
      expect(await fold.count()).toBe(1);
      expect(await fold.locator(":scope > .grow > .meta").textContent()).toMatch(/^10 times, /);
      // Each of the ten is still there, with its own reason and Undo, when asked for.
      const each = fold.getByRole("list", { name: "Each: Revised “Agent scaffolding”" });
      expect(await each.isVisible()).toBe(false);
      await fold.locator("summary").click();
      expect(await each.getByRole("button", { name: /^Undo: / }).count()).toBe(10);
      // A change to an item, without paging past the Encyclopedia's upkeep.
      await page.getByRole("button", { name: "Library", exact: true }).click();
      await expect
        .poll(async () => (await log(page)).flatMap((day) => day.rows))
        .toEqual([
          "Archived “Ten predictions for the browser in 2027”",
          "Saved “Notes on the new MCP authorization spec”",
          "Tagged 3 items “local-first”",
          "Moved “A field guide to sync engines” to the Archive",
          "Merged Topic “LLM agents” into “AI agents”",
        ]);
      await page.getByRole("combobox", { name: "By" }).selectOption("assistant");
      await expect
        .poll(async () => (await log(page)).flatMap((day) => day.rows))
        .toEqual(["Saved “Notes on the new MCP authorization spec”"]);
    } finally {
      await page.close();
    }
  });

  it("gives a change its time and its reason on a phone, with Undo beside them", async () => {
    const page = await harness.open(named("activity"), "phone", "light", "ready");
    try {
      const rows = await page.evaluate(() =>
        [...document.querySelectorAll(".activity-day > .activity-rows > .activity-row")].map(
          (row) => {
            const box = row.getBoundingClientRect();
            const undo = row.querySelector(":scope > button")?.getBoundingClientRect();
            const text = (row.querySelector(".grow") as Element).getBoundingClientRect();
            return {
              time: row.querySelector(":scope > .grow > .meta time")?.textContent ?? null,
              wide: row.scrollWidth > row.clientWidth,
              beside: undo ? undo.left >= text.right - 1 && undo.right <= box.right + 1 : null,
            };
          },
        ),
      );
      expect(rows).toHaveLength(9);
      // Every row of one change says when; the row of ten says between when.
      expect(rows.filter((row) => row.time !== null)).toHaveLength(8);
      expect(rows.some((row) => row.wide)).toBe(false);
      expect(rows.filter((row) => row.beside === false)).toEqual([]);
    } finally {
      await page.close();
    }
  });
});

describe("Membership saves by itself, a part at a time, and shows the strongest interests (#368)", () => {
  it("has no Save button: a changed field says Saved after its own words, and nothing moves", async () => {
    // Every field of the two parts that save by themselves, at the widest column and the
    // narrowest. (There were three until the member's budget went, decision 840.)
    const forms: [screen: string, fields: number][] = [
      ["membership-librarian", 7],
      ["membership-publicist", 3],
    ];
    for (const [size, [screen, expected]] of (["desktop", "phone"] as const).flatMap((size) =>
      forms.map((form) => [size, form] as const),
    )) {
      const page = await harness.open(named(screen), size, "light", "ready");
      try {
        expect(await page.getByRole("button", { name: "Save", exact: true }).count(), size).toBe(0);
        // The form's own height: what follows it on the page loads by itself.
        const tall = () =>
          page.evaluate(
            () =>
              (document.querySelector("form.settings") as Element).getBoundingClientRect().height,
          );
        const before = await tall();
        const fields = page.locator("form.settings .field");
        const count = await fields.count();
        expect(count, `${size}, ${screen}`).toBe(expected);
        for (let n = 0; n < count; n++) {
          const field = fields.nth(n);
          const said = field.locator("label span, .field-words").first();
          const name = `${size}: ${((await said.textContent()) ?? "").trim()}`;
          const kind = await field.evaluate((el) => {
            const control = el.querySelector("select, textarea, input") as HTMLInputElement;
            return control.tagName === "INPUT" ? control.type : control.tagName.toLowerCase();
          });
          const control = field.locator("select, textarea, input").first();
          // A choice is saved as it is made; words and numbers when their field is left.
          if (kind === "select") await control.selectOption({ index: 0 });
          else if (kind === "checkbox") await control.click();
          else {
            await control.fill(kind === "number" ? "2" : "Short answers.");
            await control.blur();
          }
          const mark = field.locator(".save-mark", { hasText: "Saved" });
          await mark.waitFor();
          // One mark on the page, where the change was made, and the form as tall as it was.
          expect(await page.locator(".save-mark").count(), name).toBe(1);
          expect(await tall(), name).toBe(before);
          // The mark is on the line of the field's own words, inside the field.
          const placed = await field.evaluate((el) => {
            const box = el.getBoundingClientRect();
            const drawn = (el.querySelector(".save-mark") as Element).getBoundingClientRect();
            const words = (
              el.querySelector("label span, .field-words") as Element
            ).getBoundingClientRect();
            return {
              inside: drawn.left >= box.left && drawn.right <= box.right + 0.5,
              onLine: drawn.top >= words.top - 1 && drawn.bottom <= words.top + 26,
            };
          });
          expect(placed, name).toEqual({ inside: true, onLine: true });
        }
        expect(await page.getByRole("status").filter({ hasText: "Saved" }).count(), size).toBe(1);
      } finally {
        await page.close();
      }
    }
  });

  it("lists ten of 63 interests until asked for all, each with a bar of five steps", async () => {
    const page = await harness.open(named("membership-memories"), "phone", "light", "ready");
    try {
      const section = page.locator("#interest-profile-section");
      const rows = section.locator(".interest-row");
      await rows.first().waitFor();
      expect(await rows.count()).toBe(10);
      // The review measured 3,823 pixels for the 63 rows.
      expect((await section.boundingBox())?.height).toBeLessThan(1500);
      const bars = await section.evaluate((el) =>
        [...el.querySelectorAll(".interest-bar")].map((bar) => ({
          steps: bar.children.length,
          on: bar.querySelectorAll(".on").length,
          says: bar.getAttribute("aria-label"),
        })),
      );
      expect(bars.every((bar) => bar.steps === 5)).toBe(true);
      // The strongest line is one the owner wants less of, then one they want more of.
      expect(bars.slice(0, 2)).toEqual([
        { steps: 5, on: 1, says: "Much less of this" },
        { steps: 5, on: 5, says: "Much more of this" },
      ]);
      expect(await section.getByText(/[+-]\d\.\d\d/).count()).toBe(0);
      // The owner's choice shows as chosen, in the ink.
      const chosen = rows.first().getByRole("button", { name: /^Less of this/ });
      expect(await chosen.getAttribute("aria-pressed")).toBe("true");
      await page.getByRole("button", { name: "Show all 63" }).click();
      expect(await rows.count()).toBe(63);
      await page.getByRole("button", { name: "Show the 10 strongest" }).click();
      expect(await rows.count()).toBe(10);
    } finally {
      await page.close();
    }
  });

  it("keeps the list of parts beside the part on a wide window, and starts each part at its top", async () => {
    const page = await harness.open(named("membership-memories"), "desktop", "light", "ready");
    try {
      const contents = page.getByRole("navigation", { name: "Membership sections" });
      const current = contents.locator('[aria-current="page"]');
      expect(await current.textContent()).toBe("About you");
      // The part that is shown is marked as the open source is in Feeds: tinted, with a line.
      const drawn = await current.evaluate((link) => {
        const style = getComputedStyle(link);
        return { fill: style.backgroundColor, line: style.boxShadow };
      });
      expect(parse(drawn.fill)).toEqual(await token(page, "--tint"));
      expect(drawn.line).toContain("inset");
      // The page keeps its name, and the part starts level with the list.
      expect(await page.locator(".page-header h1").textContent()).toBe("Membership");
      const tops = await page.evaluate(() => ({
        list: (document.querySelector(".settings-contents a") as Element).getBoundingClientRect()
          .top,
        part: (document.querySelector(".settings-part h2") as Element).getBoundingClientRect().top,
      }));
      expect(Math.abs(tops.part - tops.list)).toBeLessThan(12);
      // Far down a part, another is opened: it is read from its top, and the address names it.
      await page.locator("#interest-profile-section").scrollIntoViewIfNeeded();
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
      await contents.getByRole("link", { name: "The Librarian", exact: true }).click();
      await page.getByLabel("Notes to the Librarian").waitFor();
      expect(new URL(page.url()).search).toBe("?section=librarian");
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      expect(await contents.locator('[aria-current="page"]').textContent()).toBe("The Librarian");
      expect(await page.title()).toBe("The Librarian · Membership · Ink & Wit");
      // Words typed in a part are kept while another is looked at, and Back returns to it.
      await page.getByLabel("Notes to the Librarian").fill("Short answers.");
      await contents.getByRole("link", { name: "The Librarian's runs" }).click();
      await page.locator("#librarian-runs-section").waitFor();
      await page.goBack();
      await expect
        .poll(() => page.getByRole("textbox", { name: "Notes to the Librarian" }).inputValue())
        .toBe("Short answers.");
      expect(new URL(page.url()).search).toBe("?section=librarian");
    } finally {
      await page.close();
    }
  });

  it("lists the parts under the card on a phone and an upright tablet, each a page with a way back", async () => {
    for (const size of ["phone", "tablet"] as const) {
      const page = await harness.open(named("membership"), size, "light", "ready");
      try {
        const contents = page.getByRole("navigation", { name: "Membership sections" });
        const rows = contents.getByRole("link");
        await rows.first().waitFor();
        expect(await rows.locator("strong").allTextContents(), size).toEqual([
          "The Librarian",
          "About you",
          "The Publicist",
          "The Librarian's runs",
          "Invitations",
          "Extension and assistants",
          "Your data",
          "Account",
          "This device",
        ]);
        // The card first, then the list, and the whole of it in two screens at most.
        const card = await page.locator(".mc-section").boundingBox();
        const list = await contents.boundingBox();
        if (!card || !list) throw new Error("the card or the list is not drawn");
        expect(list.y, size).toBeGreaterThanOrEqual(card.y + card.height);
        const screen = page.viewportSize();
        expect(await page.evaluate(() => document.documentElement.scrollHeight), size).toBeLessThan(
          2 * (screen?.height ?? 0),
        );
        // Each row says what is in its part, in a line that is read, not cut.
        const lines = await rows.locator("small").evaluateAll((all) =>
          all.map((line) => ({
            said: (line.textContent ?? "").length,
            cut: line.scrollWidth > line.clientWidth + 1,
          })),
        );
        expect(
          lines.every((line) => line.said > 20 && !line.cut),
          size,
        ).toBe(true);
        await rows.filter({ hasText: "Account" }).click();
        await page.getByRole("heading", { level: 1, name: "Account" }).waitFor();
        expect(new URL(page.url()).search, size).toBe("?section=account");
        expect(await page.evaluate(() => window.scrollY), size).toBe(0);
        // The part's name is the title; no list of parts, and the round arrow leads back.
        expect(await contents.count(), size).toBe(0);
        const back = page.getByRole("link", { name: "Back to Membership" });
        const title = await page.locator(".page-header h1").boundingBox();
        const arrow = await back.boundingBox();
        if (!title || !arrow) throw new Error("the title or the way back is not drawn");
        expect(arrow.y + arrow.height, size).toBeLessThanOrEqual(title.y);
        await back.click();
        await rows.first().waitFor();
        expect(new URL(page.url()).search, size).toBe("");
      } finally {
        await page.close();
      }
    }
  });

  it("does not draw a part's name twice where it is the page's title", async () => {
    // On a phone "The Librarian" is the title of its page, so its section's heading is not drawn;
    // beside the list of parts it is the heading that says which part this is.
    for (const [size, shown] of [
      ["phone", false],
      ["desktop", true],
    ] as const) {
      for (const [screen, name, tag] of [
        ["membership-librarian", "The Librarian", "legend"],
        ["membership-invitations", "Invitations", "h2"],
        ["membership-device", "This device", "h2"],
      ] as const) {
        const page = await harness.open(named(screen), size, "light", "ready");
        try {
          const heading = page.locator(`.settings-part ${tag}`, { hasText: name }).first();
          await heading.waitFor({ state: "attached" });
          const box = await heading.boundingBox();
          expect((box?.width ?? 0) > 1 && (box?.height ?? 0) > 1, `${size}, ${screen}`).toBe(shown);
          // A second section of the part keeps its heading.
          if (screen === "membership-device")
            expect(
              (await page.locator(".settings-part legend", { hasText: "Appearance" }).boundingBox())
                ?.height,
              size,
            ).toBeGreaterThan(10);
        } finally {
          await page.close();
        }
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

  it("shows Undo on screen for a row marked Done while scrolled down, and moves nothing", async () => {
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

  it("draws a line along the foot of the bar that fills as the text is read, with the time left", async () => {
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

  it("keeps the line in sight on a phone while its bars are away", async () => {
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
        expect(await offered.getByRole("link", { name: "Open original" }).isVisible()).toBe(true);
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

describe("the Encyclopedia's home shows the Encyclopedia (#377)", () => {
  // The harness's home: seven changed pages, the first of them changed five times this week, and
  // two Topics, which do not fill a row of tiles.
  it("leads with what the changed pages say, each page once", async () => {
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("encyclopedia"), size, "light", "ready");
      try {
        const home = await page.evaluate(() => {
          const top = (el: Element | null | undefined) => el?.getBoundingClientRect().top ?? -1;
          const bottom = (el: Element | null | undefined) =>
            el?.getBoundingClientRect().bottom ?? -1;
          const recent = document.querySelector('section[aria-label="Recent changes"]') as Element;
          const earlier = document.querySelector('section[aria-label="Earlier changes"]');
          const topics = document.querySelector('section[aria-label="Topics"] .tiles') as Element;
          const tiles = [...recent.querySelectorAll(".tiles > li")];
          // What the phone's bars leave of the first screen.
          const bar = document.querySelector(".tabbar");
          const floor =
            bar && getComputedStyle(bar).display !== "none" ? top(bar) : window.innerHeight;
          return {
            sections: [...document.querySelectorAll(".content section > h2")].map(
              (heading) => heading.textContent,
            ),
            said: tiles.map((tile) => tile.querySelector(".summary")?.textContent ?? ""),
            saidOnFirstScreen: tiles.filter(
              (tile) => bottom(tile.querySelector(".summary")) < floor,
            ).length,
            titles: [...recent.querySelectorAll(".tile-title")]
              .concat([...(earlier?.querySelectorAll(".item-title") ?? [])])
              .map((title) => title.textContent),
            first: tiles[0]?.querySelector(".meta")?.textContent,
            // A tile's sentence starts under its name, and its last line stands on the tile's foot.
            gaps: tiles.map(
              (tile) => top(tile.querySelector(".summary")) - bottom(tile.querySelector("a")),
            ),
            feet: tiles.map((tile) =>
              Math.round(bottom(tile) - bottom(tile.querySelector(".meta"))),
            ),
            // The rule under a grid of tiles runs as far as the rule above it.
            ruled: getComputedStyle(topics).borderBottomWidth,
            lastTile: bottom(topics.lastElementChild) - bottom(topics),
          };
        });
        expect(home.sections, size).toEqual(["Recent changes", "Topics", "Earlier changes"]);
        expect(home.said, size).toHaveLength(6);
        // "The home shows text from at least three pages": here, before anything is scrolled.
        expect(home.said.filter((text) => text.length > 20).length, size).toBe(6);
        expect(home.saidOnFirstScreen, size).toBeGreaterThanOrEqual(3);
        // "A page revised five times in a day takes one row."
        expect(new Set(home.titles).size, size).toBe(home.titles.length);
        expect(home.titles, size).toHaveLength(7);
        // The count's spaces are the kind that hold, so the line never breaks inside it (#387).
        expect(home.first, size).toContain("5\u00a0changes\u00a0this\u00a0week");
        for (const gap of home.gaps) {
          expect(gap, size).toBeGreaterThanOrEqual(0);
          expect(gap, size).toBeLessThanOrEqual(12);
        }
        expect(new Set(home.feet).size, `${size}: ${home.feet.join(" ")}`).toBe(1);
        expect(home.ruled, size).toBe("1px");
        expect(home.lastTile, size).toBeCloseTo(0, 0);
        // A grid of tiles is clipped above its first row and under its last, where its rules are.
        // The ring of a link that has the keyboard must lie inside that: a tile's padding is its
        // room, in the first row and the last.
        const rings = await page.evaluate(() => {
          let least = Number.POSITIVE_INFINITY;
          let controls = 0;
          for (const grid of document.querySelectorAll(".cards.tiles")) {
            const style = getComputedStyle(grid);
            for (const control of grid.querySelectorAll<HTMLElement>("a[href], button")) {
              control.focus({ focusVisible: true } as FocusOptions);
              const ring = getComputedStyle(control);
              if (ring.outlineStyle === "none") continue;
              const reach = parseFloat(ring.outlineWidth) + parseFloat(ring.outlineOffset);
              // Read after the focus, which may have scrolled the page.
              const box = grid.getBoundingClientRect();
              const at = control.getBoundingClientRect();
              controls += 1;
              least = Math.min(
                least,
                at.top - reach - (box.top + parseFloat(style.borderTopWidth)),
                box.bottom - parseFloat(style.borderBottomWidth) - (at.bottom + reach),
              );
            }
          }
          return { controls, least };
        });
        expect(rings.controls, size).toBeGreaterThanOrEqual(8);
        expect(rings.least, size).toBeGreaterThanOrEqual(2);
      } finally {
        await page.close();
      }
    }
  });
});

describe("a dialog holds the page still, and a click beside it closes it (#379)", () => {
  it("does not scroll the page behind the Add dialog, and closes on a click on the dimmed page", async () => {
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
    const page = await harness.open(named("periodicals-mark-all"), "desktop", "light", "ready");
    try {
      const dialog = page.getByRole("dialog", { name: "Mark all as read" });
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

describe("the Library's states keep their place (#382)", () => {
  it("keeps the tabs' counts and Up next's room when it is opened again while it loads", async () => {
    for (const size of ["desktop", "tablet", "phone"] as const) {
      // Up next settles after it is drawn: on CI the block was 38 pixels shorter once its fonts
      // had arrived, and the place kept the first height. Here it is drawn 37 pixels taller than
      // it will be, by a rule that goes once the page is there.
      const page = await harness.open(
        named("library-reading"),
        size,
        "light",
        "ready",
        async (p) => {
          await p.addInitScript(() => {
            addEventListener("DOMContentLoaded", () => {
              if (sessionStorage.getItem("settled")) return;
              const style = document.createElement("style");
              style.id = "unsettled";
              style.textContent = ".up-next h2 { margin-bottom: 37px !important; }";
              document.head.append(style);
            });
          });
        },
      );
      try {
        const drawn = () =>
          page.evaluate(() => {
            const box = (selector: string) => {
              const rect = document.querySelector(selector)?.getBoundingClientRect();
              return rect ? [rect.left, rect.top, rect.width, rect.height].map(Math.round) : null;
            };
            return {
              tabs: [...document.querySelectorAll(".view-tabs a")].map((a) => a.textContent),
              upNext: box(".up-next"),
              place: document.querySelector(".up-next")?.getAttribute("aria-hidden") === "true",
              cards: document.querySelectorAll(".up-next-list > li").length,
              firstCard: box(".up-next-list > li"),
              // Where the list starts: its first row, or the first bar standing in for one.
              list: box(".lib-rows > li")?.[1] ?? box(".loading .skeleton-row")?.[1] ?? -1,
              loading: !!document.querySelector(".loading"),
              links: document.querySelectorAll(".up-next a").length,
            };
          });
        await page.locator(".lib-rows > li").first().waitFor();
        const unsettled = await drawn();
        // It settles, and the room kept is the room it has when the page is left.
        await page.evaluate(async () => {
          await document.fonts.ready;
          sessionStorage.setItem("settled", "1");
          document.getElementById("unsettled")?.remove();
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        });
        const ready = await drawn();
        expect(unsettled.upNext?.[3], size).toBe((ready.upNext?.[3] ?? 0) + 37);
        expect(ready.tabs, size).toEqual(["Unread 9", "Archive 2", "All 15"]);
        expect(ready.place, size).toBe(false);
        expect(ready.cards, size).toBe(5);

        // An item is opened and left again, and this time the Library's data is on the way.
        await page.locator(".lib-rows a.item-title").first().click();
        await page.locator(".reader-bar").waitFor();
        await page.evaluate(() => localStorage.setItem("screens.hold", "1"));
        await page.goBack();
        await page.locator(".loading").waitFor();
        const again = await drawn();
        expect(again.loading, size).toBe(true);
        // The counts the review saw vanish are still on the tabs.
        expect(again.tabs, size).toEqual(ready.tabs);
        // Up next's place is bars and nothing else, in the room Up next had: so on one column the
        // list starts where it started (it was 150 pixels higher, and jumped), and beside the
        // list the rail does not come and go.
        expect(again.place, size).toBe(true);
        expect(again.links, size).toBe(0);
        expect(again.cards, size).toBe(ready.cards);
        expect(again.upNext, size).toEqual(ready.upNext);
        expect(
          Math.abs((again.firstCard?.[3] ?? 0) - (ready.firstCard?.[3] ?? 0)),
          size,
        ).toBeLessThan(3);
        expect(again.list, size).toBe(ready.list);
      } finally {
        await page.evaluate(() => localStorage.removeItem("screens.hold")).catch(() => {});
        await page.close();
      }
    }
  });

  it("keeps no place for Up next the first time, when nothing is known of it", async () => {
    const page = await harness.open(named("library-reading"), "phone", "light", "loading");
    try {
      await page.locator(".loading").waitFor();
      expect(await page.locator(".up-next").count()).toBe(0);
      expect(await page.locator(".view-tabs .count").count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it("says offline calmly, and offers Add on the shelf that says to add", async () => {
    for (const theme of THEMES) {
      const offline = await harness.open(named("library-reading"), "phone", theme, "offline");
      try {
        const notice = offline.locator(".failure");
        await notice.waitFor();
        // Nothing went wrong: a status, in a card's own quiet frame, not an alert in red.
        expect(await notice.locator('[role="status"]').count(), theme).toBe(1);
        expect(await offline.locator('[role="alert"]').count(), theme).toBe(0);
        const frame = parse(await notice.evaluate((el) => getComputedStyle(el).borderTopColor));
        expect(frame, theme).toEqual(await token(offline, "--hairline"));
        expect(frame, theme).not.toEqual(await token(offline, "--danger"));
        await expect(notice.getByRole("button", { name: "Try again" }).count()).resolves.toBe(1);
      } finally {
        await offline.close();
      }
      // A fault keeps its red.
      const failed = await harness.open(named("library-reading"), "phone", theme, "error");
      try {
        const notice = failed.locator(".failure");
        await notice.waitFor();
        expect(await notice.locator('[role="alert"]').count(), theme).toBe(1);
        expect(
          parse(await notice.evaluate((el) => getComputedStyle(el).borderTopColor)),
          theme,
        ).toEqual(await token(failed, "--danger"));
      } finally {
        await failed.close();
      }
    }
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("library-reading"), size, "light", "nothing-to-read");
      try {
        await page.getByRole("button", { name: "Add a link or a file" }).click();
        await page.getByRole("dialog", { name: "Add to your Library" }).waitFor();
      } finally {
        await page.close();
      }
      // A library that holds nothing welcomes its member instead (decision 848), and the
      // welcome's Add opens the same dialog.
      const welcome = await harness.open(named("library-reading"), size, "light", "empty");
      try {
        await welcome.locator(".first-ways").getByRole("button", { name: "Add" }).click();
        await welcome.getByRole("dialog", { name: "Add to your Library" }).waitFor();
      } finally {
        await welcome.close();
      }
    }
  });

  it("draws the drop overlay over the window, not in the page's column", async () => {
    for (const size of ["desktop", "tablet"] as const) {
      const page = await harness.open(named("library-reading"), size, "light", "ready");
      try {
        await page.locator(".lib-rows > li").first().waitFor();
        const data = await page.evaluateHandle(() => {
          const transfer = new DataTransfer();
          transfer.setData("text/uri-list", "https://example.com/an-article");
          transfer.setData("text/plain", "https://example.com/an-article");
          return transfer;
        });
        await page.dispatchEvent("body", "dragenter", { dataTransfer: data });
        const overlay = page.getByTestId("drop-overlay");
        await overlay.waitFor();
        const drawn = await overlay.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          return {
            box: [rect.left, rect.top, rect.width, rect.height].map(Math.round),
            window: [window.innerWidth, window.innerHeight],
          };
        });
        // The review saw a band of 760 pixels in the middle of the page.
        const [width, height] = drawn.window as [number, number];
        expect(drawn.box, size).toEqual([12, 12, width - 24, height - 24]);
      } finally {
        await page.close();
      }
    }
  });
});

describe("the welcome and the Add dialog, screen by screen (#469)", () => {
  it("gives each way a card with room for its address and its buttons, and a phone what a phone can do", async () => {
    for (const size of ["desktop", "tablet-landscape", "phone"] as const) {
      const page = await harness.open(named("library-reading"), size, "light", "empty");
      try {
        await page.locator(".way-buttons").getByRole("button", { name: "Copy" }).waitFor();
        const drawn = await page.evaluate(() => {
          const box = (el: Element) => {
            const rect = el.getBoundingClientRect();
            return {
              left: Math.round(rect.left),
              top: Math.round(rect.top),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
              bottom: Math.round(rect.bottom),
            };
          };
          const ways = document.querySelector(".ways") as HTMLElement;
          const address = ways.querySelector(".copy-row code") as HTMLElement;
          return {
            cards: [...ways.children].map(box),
            headings: [...ways.querySelectorAll("h3")].map((h) => h.textContent),
            words: ways.textContent ?? "",
            address: {
              ...box(address),
              line: Number.parseFloat(getComputedStyle(address).lineHeight),
            },
            buttons: [...ways.querySelectorAll(".way-buttons > *")].map(box),
            line: box(document.querySelector(".first-ways > p") as Element),
          };
        });
        expect(drawn.cards.length, size).toBe(3);
        if (size === "desktop") {
          // Three in a row, each wide enough for what it holds.
          expect(new Set(drawn.cards.map((card) => card.top)).size).toBe(1);
          for (const card of drawn.cards) expect(card.width).toBeGreaterThanOrEqual(320);
          expect(drawn.headings).toEqual([
            "Add a link or a file",
            "Save from Chrome",
            "Connect an assistant",
          ]);
        } else {
          // One under another, no wider than the line above them.
          for (const card of drawn.cards) {
            expect(card.left, size).toBe(drawn.cards[0]?.left);
            expect(card.width, size).toBeLessThanOrEqual(560);
          }
          for (let i = 1; i < drawn.cards.length; i++)
            expect(drawn.cards[i]?.top, size).toBeGreaterThan(drawn.cards[i - 1]?.bottom ?? 0);
          // Nothing is dropped on a touch screen, and no Chrome extension installed on one.
          expect(drawn.headings, size).toEqual([
            "Add a link or a file",
            "Share from another app",
            "Connect an assistant",
          ]);
          expect(drawn.words, size).not.toMatch(/drop|Chrome|extension/i);
        }
        // The connector's address is one line, and what is done with it one row under it: two
        // buttons of one height, neither in two lines.
        expect(drawn.address.height, size).toBeLessThan(drawn.address.line * 2 + 12);
        expect(drawn.buttons.length, size).toBe(2);
        const [copy, guide] = drawn.buttons;
        expect(copy?.top, size).toBe(guide?.top);
        expect(copy?.height, size).toBe(guide?.height);
        expect(copy?.height, size).toBeLessThanOrEqual(44);
        expect(copy?.top, size).toBeGreaterThanOrEqual(drawn.address.top + drawn.address.height);
        expect(guide?.left, size).toBeGreaterThan((copy?.left ?? 0) + (copy?.width ?? 0));
      } finally {
        await page.close();
      }
    }
    // An empty shelf of a library that holds something says less on a phone, and offers the same.
    const shelf = await harness.open(named("library-reading"), "phone", "light", "nothing-to-read");
    try {
      const empty = shelf.locator(".empty");
      await empty.waitFor();
      expect(await empty.textContent()).not.toMatch(/drop|extension/i);
      await empty.getByRole("button", { name: "Add a link or a file" }).waitFor();
    } finally {
      await shelf.close();
    }
  });

  it("stands each link's choice in one column, and frames a place to drop files only where files are dropped", async () => {
    for (const size of ["desktop", "tablet", "phone"] as const) {
      const page = await harness.open(named("add-links"), size, "light", "ready");
      try {
        const dialog = page.getByRole("dialog", { name: "Add to your Library" });
        await dialog.locator(".link-plan-row select").first().waitFor();
        const drawn = await dialog.evaluate((el) => {
          const box = (node: Element) => {
            const rect = node.getBoundingClientRect();
            return {
              left: Math.round(rect.left),
              right: Math.round(rect.right),
              top: Math.round(rect.top),
              bottom: Math.round(rect.bottom),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            };
          };
          const area = el.querySelector(".drop-area") as HTMLElement;
          return {
            rows: [...el.querySelectorAll(".link-plan-row")].map((row) => ({
              row: box(row),
              link: box(row.querySelector(".link-plan-link") as Element),
              choice: box(row.querySelector("select") as Element),
            })),
            area: {
              words: (area.textContent ?? "").trim(),
              frame: getComputedStyle(area).borderTopStyle,
              button: box(area.querySelector(".upload") as Element),
            },
          };
        });
        expect(drawn.rows.length, size).toBe(3);
        // One column of choices, whatever each says: the longest once fell under its link while
        // the others stood beside theirs.
        expect(new Set(drawn.rows.map((row) => row.choice.left)).size, size).toBe(1);
        expect(new Set(drawn.rows.map((row) => row.choice.width)).size, size).toBe(1);
        for (const { row, link, choice } of drawn.rows) {
          expect(choice.right, size).toBeLessThanOrEqual(row.right);
          if (size === "phone") {
            // Under its link, and as wide as the dialog's fields.
            expect(choice.top, size).toBeGreaterThanOrEqual(link.bottom);
            expect(choice.width, size).toBe(row.width);
          } else {
            // Beside its link, which keeps a readable share of the row.
            expect(choice.left, size).toBeGreaterThanOrEqual(link.right);
            expect(choice.top, size).toBeLessThan(link.bottom);
            expect(link.width, size).toBeGreaterThanOrEqual(150);
          }
        }
        if (size === "desktop") {
          expect(drawn.area.frame).toBe("dashed");
          expect(drawn.area.words).toBe("Drop PDF or EPUB files here, or choose files");
        } else {
          // Nothing is dropped on a touch screen: one button, as tall as the others there.
          expect(drawn.area.frame, size).toBe("none");
          expect(drawn.area.words, size).toBe("Choose PDF or EPUB files");
          expect(drawn.area.button.height, size).toBeGreaterThanOrEqual(40);
        }
      } finally {
        await page.close();
      }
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

  it("keeps Sign out in reach while a notice stays at the foot of the window", async () => {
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

describe("a Collection reads like a page of the Library (#389)", () => {
  /** Each row's title and the line under it, as drawn. */
  const rows = (page: Page) =>
    page.evaluate(() =>
      [...document.querySelectorAll(".content .item-row")].map((row) => ({
        title: row.querySelector(".item-title")?.textContent ?? "",
        // The age counts from now, so two pages drawn a moment apart may differ in it.
        line: (row.querySelector(".meta")?.textContent ?? "").replace(/\s+/g, " ").trim(),
        dated: row.querySelector(".meta time") !== null,
      })),
    );

  it("says what each tile holds, on one line under its name", async () => {
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("collections"), size, "light", "ready");
      try {
        const tiles = await page.evaluate(() =>
          [...document.querySelectorAll(".tiles > li")].map((tile) => {
            const line = tile.querySelector(".meta") as HTMLElement;
            return {
              words: line.textContent ?? "",
              // One line of its own text, not a wrapped one.
              lines: Math.round(
                line.getBoundingClientRect().height /
                  Number.parseFloat(getComputedStyle(line).lineHeight),
              ),
            };
          }),
        );
        expect(
          tiles.map((tile) => tile.words),
          size,
        ).toEqual(["4 items", "2 items", "1 item · Not for publication"]);
        expect(
          tiles.map((tile) => tile.lines),
          size,
        ).toEqual([1, 1, 1]);
      } finally {
        await page.close();
      }
    }
  });

  it("titles its page with its name, and draws its rows as the Library draws them", async () => {
    for (const size of ["desktop", "phone"] as const) {
      const library = await harness.open(named("library-all"), size, "light", "ready");
      const collection = await harness.open(named("collection"), size, "light", "ready");
      try {
        // A title to read: no field on the page, and what it holds on the line under it.
        expect(await collection.locator(".content input, .content textarea").count(), size).toBe(0);
        expect(await collection.locator(".page-header h1").textContent(), size).toBe(
          "Agent design",
        );
        expect(await collection.locator(".page-header .lede").textContent(), size).toBe("4 items");
        const inLibrary = new Map((await rows(library)).map((row) => [row.title, row]));
        const inCollection = await rows(collection);
        expect(inCollection, size).toHaveLength(4);
        for (const row of inCollection) {
          expect(row.dated, `${row.title} on a ${size}`).toBe(true);
          expect(row.line, `${row.title} on a ${size}`).toBe(inLibrary.get(row.title)?.line);
        }
      } finally {
        await library.close();
        await collection.close();
      }
    }
  });

  it("keeps what a Collection has besides its items under More, with a tick while it is on", async () => {
    const page = await harness.open(named("collection-menu"), "phone", "light", "ready");
    try {
      const menu = page.locator(".menu-items");
      expect(await menu.locator("button").allTextContents()).toEqual([
        "Rename…",
        "Not for publication",
        "Remove Collection",
      ]);
      const kept = menu.getByRole("button", { name: "Not for publication" });
      expect(await kept.getAttribute("aria-pressed")).toBe("true");
      // The tick is drawn at the row's end, and the row's words do not wrap for it.
      const drawn = await kept.evaluate((button) => {
        const tick = button.querySelector("svg") as SVGElement;
        return {
          tick: tick.getBoundingClientRect().right,
          row: button.getBoundingClientRect().right,
          height: button.getBoundingClientRect().height,
        };
      });
      expect(drawn.row - drawn.tick).toBeLessThanOrEqual(16);
      expect(drawn.height).toBeLessThanOrEqual(48);
      expect(await page.getByTestId("not-for-publication").textContent()).toBe(
        "Not for publication: the Publicist never uses these items",
      );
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

describe("the Writing desk and Search say a thing once (#389)", () => {
  it("heads a pitch with its few words, and names each item under it once", async () => {
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("desk"), size, "light", "ready");
      try {
        const pitch = await page.evaluate(() => {
          const card = document.querySelector(".pitch") as HTMLElement;
          const heading = card.querySelector("h3") as HTMLElement;
          const angle = card.querySelector(".pitch-angle") as HTMLElement;
          const support = card.querySelector(".pitch-support") as HTMLElement;
          const left = (el: Element | null) =>
            Math.round((el as Element).getBoundingClientRect().left);
          return {
            heading: heading.textContent,
            headingLines: Math.round(
              heading.getBoundingClientRect().height /
                Number.parseFloat(getComputedStyle(heading).lineHeight),
            ),
            angle: { tag: angle.tagName, weight: Number(getComputedStyle(angle).fontWeight) },
            titles: [...support.querySelectorAll("a")].map((a) => a.textContent),
            passages: support.querySelectorAll("q").length,
            edges: [left(support.querySelector("strong")), left(support.querySelector("a"))],
          };
        });
        // The review read a heading of six bold lines: the angle. The heading is the few words
        // the Publicist gives the pitch, and the angle is text under it.
        expect(pitch.heading, size).toBe("AI agents");
        expect(pitch.headingLines, size).toBe(1);
        expect(pitch.angle, size).toEqual({ tag: "P", weight: 400 });
        // Two passages of one item stand under its one name.
        expect(pitch.titles, size).toEqual([
          "The bitter lesson, revisited",
          "Thread: why every agent needs an undo button",
        ]);
        expect(pitch.passages, size).toBe(2);
        // The sources start where their heading starts.
        expect(pitch.edges[1], size).toBe(pitch.edges[0]);
      } finally {
        await page.close();
      }
    }
  });

  it("shows a draft's sources as numbers, in its text and beside it, and keeps the caret", async () => {
    const page = await harness.open(named("draft"), "desktop", "light", "ready");
    try {
      const editor = page.getByRole("textbox", { name: "Draft" });
      const text = await editor.inputValue();
      // No mark as it is stored, in the text or in the list: each is its source's number.
      expect(text).not.toMatch(/\[(highlight|note|item):/);
      expect(text.match(/\[source\u00a0\d+\]/g)).toEqual([
        "[source\u00a01]",
        "[source\u00a02]",
        "[source\u00a03]",
      ]);
      const sources = page.getByRole("region", { name: "Sources" });
      expect(await sources.locator(".source-numbers").allTextContents()).toEqual([
        "Source 1",
        "Source 2",
        "Source 3",
      ]);
      expect(await sources.textContent()).not.toMatch(/\[(highlight|note|item):/);
      // A number typed in the middle of the text becomes the field's own spelling of it, and the
      // caret stays behind what was typed: a field given new text would send it to the end.
      await editor.evaluate((field: HTMLTextAreaElement) => {
        const at = field.value.indexOf("Most reading");
        field.focus();
        field.setSelectionRange(at, at);
      });
      await editor.pressSequentially("[source 1] ");
      const typed = await editor.evaluate((field: HTMLTextAreaElement) => ({
        value: field.value,
        caret: field.selectionStart,
      }));
      const at = typed.value.indexOf("[source\u00a01] Most reading");
      expect(at).toBeGreaterThan(0);
      expect(typed.caret).toBe(at + "[source 1] ".length);
      // The draft saves itself, and its page says so where it is in sight (#934): at its top, in
      // the bar that stays there. The save leaves the text and the caret as they were.
      const mark = page.locator(".reader-bar .save-mark");
      await expect.poll(() => mark.textContent(), { timeout: 5000 }).toBe("Saved");
      expect(await mark.isVisible()).toBe(true);
      expect(
        await editor.evaluate((field: HTMLTextAreaElement) => [field.value, field.selectionStart]),
      ).toEqual([typed.value, typed.caret]);
    } finally {
      await page.close();
    }
  });

  it("goes on with a draft of its own when it was changed elsewhere, on the same page (#934)", async () => {
    const page = await harness.open(named("draft-elsewhere"), "desktop", "light", "ready");
    try {
      // The address moved; the field, its words and what is typed next did not.
      const editor = page.getByRole("textbox", { name: "Draft" });
      expect(await editor.inputValue()).toContain("I have not turned one on since.");
      // The other draft is another page, read afresh.
      await page.getByRole("link", { name: "Open the other one" }).click();
      await page.waitForURL("**/desk/drafts/dr1");
      await expect.poll(() => editor.inputValue()).toBe("Written on the phone.");
    } finally {
      await page.close();
    }
  });

  it("puts Search's kinds and filters on one row on a phone, over results on hairlines", async () => {
    const page = await harness.open(named("search"), "phone", "light", "ready");
    try {
      const drawn = await page.evaluate(() => {
        const filters = document.querySelector(".search-filters") as HTMLElement;
        const first = document.querySelector(".result-row") as HTMLElement;
        const probe = document.createElement("div");
        probe.style.color = "var(--hairline)";
        document.body.append(probe);
        const hairline = getComputedStyle(probe).color;
        probe.remove();
        return {
          middles: [...filters.querySelectorAll("button, select")].map((control) => {
            const box = control.getBoundingClientRect();
            return Math.round(box.top + box.height / 2);
          }),
          first: first.getBoundingClientRect().top,
          scrolls: filters.scrollWidth > filters.clientWidth,
          edges: [filters.getBoundingClientRect().left, filters.getBoundingClientRect().right],
          width: window.innerWidth,
          lines: [getComputedStyle(first).borderBottomColor, hairline],
        };
      });
      // Five kinds and three filters, all on one line.
      expect(drawn.middles).toHaveLength(8);
      expect(Math.max(...drawn.middles) - Math.min(...drawn.middles)).toBeLessThanOrEqual(1);
      // The review measured the first result at 395 pixels, under five rows of controls.
      expect(drawn.first).toBeLessThan(280);
      // The row scrolls sideways and runs to the screen's edges, so what is cut off shows.
      expect(drawn.scrolls).toBe(true);
      expect(drawn.edges).toEqual([0, drawn.width]);
      expect(drawn.lines[0]).toBe(drawn.lines[1]);
      // The last filter is reached by scrolling the row, not the page.
      const collection = page.getByRole("combobox", { name: "Collection" });
      await collection.scrollIntoViewIfNeeded();
      const box = await collection.boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= drawn.width).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(drawn.width);
    } finally {
      await page.close();
    }
  });

  it("hands the words that were searched for to Chat, for the owner to send", async () => {
    const page = await harness.open(named("search"), "desktop", "light", "ready");
    try {
      const ask = page.getByRole("link", { name: "Ask the Librarian in Chat" });
      expect(await ask.getAttribute("href")).toBe("/chat?ask=agent%20undo");
      await ask.click();
      const field = page.getByRole("textbox", { name: "Message the Librarian" });
      await field.waitFor();
      await expect.poll(() => field.inputValue()).toBe("agent undo");
      // The field is ready to go on in, nothing was sent, and the address let go of the words.
      expect(await field.evaluate((el) => el === document.activeElement)).toBe(true);
      await expect.poll(() => new URL(page.url()).search).toBe("");
      expect(new URL(page.url()).pathname).toBe("/chat");
      expect(await page.getByRole("button", { name: "Send" }).isEnabled()).toBe(true);
    } finally {
      await page.close();
    }
  });
});

describe("the account pages read as one hand (#390)", () => {
  it("sets Membership's explanations at 13 pixels, regular, and its fields in one face", async () => {
    for (const name of [
      "membership-librarian",
      "membership-publicist",
      "membership-device",
      "membership-memories",
      "membership-runs",
    ]) {
      const page = await harness.open(named(name), "desktop", "light", "ready");
      try {
        const drawn = await page.evaluate(() => {
          const said = [
            ...document.querySelectorAll<HTMLElement>(
              ".settings-page p > small, .settings-page label small",
            ),
          ].filter((el) => el.checkVisibility() && (el.textContent ?? "").trim());
          const fields = [
            ...document.querySelectorAll<HTMLElement>(
              ".settings-page :is(input:not([type=checkbox], [type=radio]), select, textarea)",
            ),
          ].filter((el) => el.checkVisibility());
          return {
            hints: [
              ...new Set(
                said.map(
                  (el) => `${getComputedStyle(el).fontSize} ${getComputedStyle(el).fontWeight}`,
                ),
              ),
            ],
            count: said.length,
            faces: [...new Set(fields.map((el) => getComputedStyle(el).fontFamily))],
            body: getComputedStyle(document.querySelector(".settings-page") as Element).fontFamily,
            // What a part is for, under its name: the page's own size on every part (#469).
            intros: [...document.querySelectorAll(".settings-page :is(section, fieldset)")]
              .map((part) => part.querySelector<HTMLElement>(":scope > p.muted"))
              .filter((el) => el?.checkVisibility())
              .map((el) => getComputedStyle(el as HTMLElement).fontSize),
            page: getComputedStyle(document.querySelector(".settings-page") as Element).fontSize,
          };
        });
        // The review read 12 pixels in a heavier weight: fine print beside the fields it explains.
        // A part with no fine print has none to measure; This device has some under each choice.
        if (name === "membership-device") expect(drawn.count, name).toBeGreaterThan(0);
        if (drawn.count) expect(drawn.hints, name).toEqual(["13px 400"]);
        // The pass found the parts' first lines in two sizes: fine print on four parts, the
        // page's size on three.
        expect(drawn.intros.length, name).toBeGreaterThan(0);
        expect([...new Set(drawn.intros)], name).toEqual([drawn.page]);
        // A text area stood in the reading face beside fields in the display face.
        if (drawn.faces.length) expect(drawn.faces, name).toEqual([drawn.body]);
      } finally {
        await page.close();
      }
    }
  });

  it("draws a device that gets notifications as a row, its buttons clear of its words", async () => {
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("membership-device"), size, "light", "ready");
      try {
        const rows = await page.evaluate(() =>
          [...document.querySelectorAll(".push-devices > li")].map((row) => {
            const words = (row.querySelector(".item-row") as HTMLElement).getBoundingClientRect();
            const title = row.querySelector(".item-title") as HTMLElement;
            const buttons = [...row.querySelectorAll("button")].map((b) =>
              b.getBoundingClientRect(),
            );
            const range = document.createRange();
            range.selectNodeContents(row.querySelector(".meta") as HTMLElement);
            const meta = range.getBoundingClientRect();
            return {
              titleLines: Math.round(
                title.getBoundingClientRect().height /
                  Number.parseFloat(getComputedStyle(title).lineHeight),
              ),
              // The words end before the first button begins, or stand over it.
              clear: buttons.every(
                (b) =>
                  b.left >= Math.max(meta.right, title.getBoundingClientRect().right) ||
                  b.top >= words.bottom,
              ),
              under: buttons.every((b) => b.top >= words.bottom),
              names: [...row.querySelectorAll("button")].map((b) => b.textContent),
            };
          }),
        );
        expect(rows, size).toHaveLength(2);
        for (const row of rows) {
          expect(row.names, size).toEqual(["Send a test", "Remove"]);
          expect(row.titleLines, size).toBe(1);
          // The review's picture: "last notified Dec 1" ran under the first button.
          expect(row.clear, size).toBe(true);
          expect(row.under, size).toBe(size === "phone");
        }
      } finally {
        await page.close();
      }
    }
  });

  it("lists the keyboard's shortcuts where there is something to point with, and not on a phone", async () => {
    for (const [size, listed] of [
      ["desktop", true],
      ["phone", false],
      ["tablet", false],
    ] as const) {
      const page = await harness.open(named("membership-device"), size, "light", "ready");
      try {
        await page.getByRole("group", { name: "Reading" }).waitFor();
        expect(await page.getByRole("heading", { name: "Keyboard shortcuts" }).count(), size).toBe(
          listed ? 1 : 0,
        );
        if (size !== "phone") continue;
        // A choice's name stands over its values, which share one line.
        const choices = await page.evaluate(() =>
          [...document.querySelectorAll(".choice-row")].map((row) => {
            const tops = [...row.querySelectorAll("label")].map((label) =>
              Math.round(label.getBoundingClientRect().top),
            );
            const name = (
              row.querySelector(".choice-label") as HTMLElement
            ).getBoundingClientRect();
            return { lines: new Set(tops).size, over: tops.every((top) => top >= name.bottom - 1) };
          }),
        );
        expect(choices).toEqual([
          { lines: 1, over: true },
          { lines: 1, over: true },
        ]);
      } finally {
        await page.close();
      }
    }
    // The list of parts does not promise them either.
    const parts = await harness.open(named("membership"), "phone", "light", "ready");
    try {
      const about = parts.locator(".settings-parts a", { hasText: "This device" }).locator("small");
      expect(await about.textContent()).toBe(
        "Notifications, offline copies, appearance and reading.",
      );
    } finally {
      await parts.close();
    }
  });

  it("gives a deleted item's title the row's width on a phone, with its buttons under it", async () => {
    const page = await harness.open(named("deleted"), "phone", "light", "ready");
    try {
      const rows = await page.evaluate(() =>
        [...document.querySelectorAll('[aria-label="Deleted items"] > li')].map((row) => {
          const title = row.querySelector(".item-title") as HTMLElement;
          const box = title.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(title);
          return {
            // The review: about 100 pixels beside the buttons, and three lines.
            room: Math.round(
              (row.querySelector(".item-row") as HTMLElement).getBoundingClientRect().width,
            ),
            lines: Math.round(box.height / Number.parseFloat(getComputedStyle(title).lineHeight)),
            words: Math.round(range.getBoundingClientRect().width),
            under: [...row.querySelectorAll("button")].every(
              (b) => b.getBoundingClientRect().top >= box.bottom,
            ),
            bars: row.querySelectorAll('[role="progressbar"]').length,
          };
        }),
      );
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row.room).toBeGreaterThanOrEqual(340);
        // A title that fits the row is one line.
        if (row.words < row.room) expect(row.lines).toBe(1);
        expect(row.under).toBe(true);
        expect(row.bars).toBe(0);
      }
    } finally {
      await page.close();
    }
  });
});

describe("Membership, the account and the signed-out card, screen by screen (#469)", () => {
  it("draws a choice among a few as joined values, a figure as wide as its words, and buttons of one height", async () => {
    // A choice on This device: its values touch, share a line, and the chosen one is filled.
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("membership-device"), size, "light", "ready");
      try {
        const groups = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>(".segments")].map((group) => {
            const values = [...group.querySelectorAll("label")].map((label) => {
              const box = label.getBoundingClientRect();
              return {
                left: Math.round(box.left),
                right: Math.round(box.right),
                top: Math.round(box.top),
                height: Math.round(box.height),
                chosen: label.querySelector("input")?.checked ?? false,
                fill: getComputedStyle(label).backgroundColor,
                // The radio button itself is not drawn, and covers its value.
                button: getComputedStyle(label.querySelector("input") as Element).opacity,
              };
            });
            return values;
          }),
        );
        expect(groups.length, size).toBe(3);
        for (const values of groups) {
          expect(new Set(values.map((value) => value.top)).size, size).toBe(1);
          expect(new Set(values.map((value) => value.height)).size, size).toBe(1);
          for (let i = 1; i < values.length; i++)
            expect(values[i]?.left, size).toBe(values[i - 1]?.right);
          const chosen = values.filter((value) => value.chosen);
          expect(chosen.length, size).toBe(1);
          for (const value of values) {
            expect(value.button, size).toBe("0");
            if (!value.chosen) expect(value.fill, size).not.toBe(chosen[0]?.fill);
          }
          if (size === "phone") expect(values[0]?.height).toBeGreaterThanOrEqual(44);
        }
      } finally {
        await page.close();
      }
    }

    // The runs' figures: the review's pass found a caption in four short lines under its number.
    const runs = await harness.open(named("membership-runs"), "desktop", "light", "ready");
    try {
      const captions = await runs.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".run-figures dt")].map((dt) => ({
          words: (dt.textContent ?? "").trim(),
          lines: Math.round(
            dt.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(dt).lineHeight),
          ),
        })),
      );
      expect(captions.length).toBe(2);
      for (const caption of captions) expect(caption.lines, caption.words).toBe(1);
    } finally {
      await runs.close();
    }

    // The two buttons that add a way to sign in: one height, on one line, clear of each other.
    for (const size of ["desktop", "phone"] as const) {
      const ways = await harness.open(named("membership-ways"), size, "light", "empty");
      try {
        const buttons = await ways.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>("p.passkey-add button")].map((button) => {
            const box = button.getBoundingClientRect();
            return {
              top: Math.round(box.top),
              bottom: Math.round(box.bottom),
              left: Math.round(box.left),
              right: Math.round(box.right),
            };
          }),
        );
        expect(buttons.length, size).toBe(2);
        expect(buttons[1]?.top, size).toBe(buttons[0]?.top);
        expect(buttons[1]?.bottom, size).toBe(buttons[0]?.bottom);
        expect((buttons[1]?.left ?? 0) - (buttons[0]?.right ?? 0), size).toBeGreaterThanOrEqual(8);
      } finally {
        await ways.close();
      }
    }
  });

  it("names a confirm page inside the shell, and keeps the card's small line whole on a phone", async () => {
    for (const [name, title] of [
      ["confirm", "Confirm it is you"],
      ["confirm-email", "Confirm your e-mail address"],
    ] as const) {
      const page = await harness.open(named(name), "desktop", "light", "ready");
      try {
        const drawn = await page.evaluate(() => {
          const heading = document.querySelector<HTMLElement>("#content h1");
          const button = document.querySelector<HTMLElement>("#content .sign-in button.large");
          return {
            title: heading?.textContent,
            lines: heading
              ? Math.round(
                  heading.getBoundingClientRect().height /
                    Number.parseFloat(getComputedStyle(heading).lineHeight),
                )
              : 0,
            button: Math.round(button?.getBoundingClientRect().width ?? 0),
          };
        });
        expect(drawn.title, name).toBe(title);
        expect(drawn.lines, name).toBe(1);
        // The review's pass found a button 740 pixels wide under one line of words.
        expect(drawn.button, name).toBeGreaterThan(200);
        expect(drawn.button, name).toBeLessThanOrEqual(448);
      } finally {
        await page.close();
      }
      // Signed out, the card's lockup is the heading, and the page adds none.
      const card = await harness.open(named(name), "desktop", "light", "signed-out");
      try {
        expect(await card.locator("h1").count(), name).toBe(1);
        expect(await card.locator(".welcome-card .page-header").count(), name).toBe(0);
      } finally {
        await card.close();
      }
    }

    const phone = await harness.open(named("sign-in"), "phone", "light", "signed-out");
    try {
      const small = await phone.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".lockup-small")].map((line) =>
          Math.round(
            line.getBoundingClientRect().height /
              Number.parseFloat(getComputedStyle(line).lineHeight),
          ),
        ),
      );
      // "Society" stood alone on a second line.
      expect(small).toEqual([1, 1]);
    } finally {
      await phone.close();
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

describe("an Encyclopedia page, a draft and Search, screen by screen (#469)", () => {
  it("draws a button as wide as its words, a note as a row with one menu, and a title that is never cut", async () => {
    // A note of the owner's on a page: its words and one More menu, as a note is in the reader.
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("encyclopedia-topic"), size, "light", "ready");
      try {
        const drawn = await page.evaluate(() => {
          const rows = [
            ...document.querySelectorAll<HTMLElement>('[aria-label="Notes on this page"] > li'),
          ];
          const send = document.querySelector<HTMLElement>(".comment-form > button");
          const form = send?.parentElement;
          const reply = document.querySelector<HTMLElement>(".comments .reply");
          const field = reply?.querySelector("input")?.getBoundingClientRect();
          const button = reply?.querySelector("button")?.getBoundingClientRect();
          return {
            buttons: rows.map((row) =>
              [...row.querySelectorAll("button")].map((b) => b.getAttribute("aria-label")),
            ),
            send: Math.round(send?.getBoundingClientRect().width ?? 0),
            form: Math.round(form?.getBoundingClientRect().width ?? 0),
            // The reply's field and its button: one line, their middles together, 8 apart.
            apart: field && button ? Math.round(button.left - field.right) : -1,
            middles:
              field && button
                ? Math.abs(field.top + field.height / 2 - (button.top + button.height / 2))
                : 99,
            end:
              reply && button ? Math.round(reply.getBoundingClientRect().right - button.right) : 99,
          };
        });
        expect(drawn.buttons.length, size).toBeGreaterThan(0);
        for (const buttons of drawn.buttons) expect(buttons, size).toEqual(["More for this note"]);
        // The pass found "Send to the Librarian" as wide as its box, like a field with no frame.
        expect(drawn.send, size).toBeGreaterThan(100);
        expect(drawn.send, size).toBeLessThan(drawn.form / 2 + 40);
        expect(drawn.apart, size).toBe(8);
        expect(drawn.middles, size).toBeLessThanOrEqual(1);
        expect(drawn.end, size).toBe(0);
      } finally {
        await page.close();
      }
    }

    // A draft's title is all there at every width: it wraps where it was cut at the field's end.
    for (const size of ["desktop", "tablet-landscape", "tablet", "phone"] as const) {
      const page = await harness.open(named("draft"), size, "light", "ready");
      try {
        const drawn = await page.evaluate(() => {
          const title = document.querySelector<HTMLTextAreaElement>("textarea.title-input");
          const mark = [...document.querySelectorAll<HTMLElement>("button")].find(
            (button) => button.textContent?.trim() === "Mark published",
          );
          return {
            cut: title
              ? title.scrollHeight > title.clientHeight || title.scrollWidth > title.clientWidth
              : true,
            tall: Math.round(title?.getBoundingClientRect().height ?? 0),
            mark: Math.round(mark?.getBoundingClientRect().width ?? 0),
          };
        });
        expect(drawn.cut, size).toBe(false);
        if (size !== "desktop") expect(drawn.tall, size).toBeGreaterThanOrEqual(44);
        // The title of the demo draft is two lines beside the sources on a tablet on its side.
        if (size === "tablet-landscape") expect(drawn.tall).toBeGreaterThan(80);
        expect(drawn.mark, size).toBeGreaterThan(90);
        expect(drawn.mark, size).toBeLessThan(160);
      } finally {
        await page.close();
      }
    }
  });
});

describe("the Encyclopedia finds a page by its name (#387)", () => {
  it("finds as it is typed, keeps what was typed for the way back, and goes into the text on Enter", async () => {
    const page = await harness.open(named("encyclopedia"), "desktop", "light", "ready");
    try {
      const field = page.getByRole("searchbox", { name: "Search the Encyclopedia" });
      await field.waitFor();
      // The review found a second Search button beside the app's own.
      expect(await page.locator("main").getByRole("button", { name: "Search" }).count()).toBe(0);
      const entries = await page.evaluate(() => history.length);
      await field.pressSequentially("agent");
      const found = page.getByRole("list", { name: "Pages found" });
      await expect
        .poll(() => found.getByRole("link").allTextContents())
        .toEqual(["Agent scaffolding", "AI agents"]);
      // What is typed is in the address, in place of the entry: five letters, no five steps back.
      await expect.poll(() => new URL(page.url()).search).toBe("?find=agent");
      expect(await page.evaluate(() => history.length)).toBe(entries);
      expect(await field.inputValue()).toBe("agent");
      // A page found and left again: the way back returns to what was found.
      await found.getByRole("link", { name: "Agent scaffolding" }).click();
      await page.getByRole("heading", { level: 1, name: "Agent scaffolding" }).waitFor();
      await page.goBack();
      await expect
        .poll(() => found.getByRole("link").allTextContents())
        .toEqual(["Agent scaffolding", "AI agents"]);
      expect(await field.inputValue()).toBe("agent");
      // Enter searches what the pages say, in the app: the page is not loaded again.
      await page.evaluate(() => Object.assign(window, { stayed: true }));
      await field.press("Enter");
      await expect.poll(() => new URL(page.url()).pathname).toBe("/search");
      expect(new URL(page.url()).search).toBe("?kind=page&q=agent");
      expect(await page.evaluate(() => (window as { stayed?: boolean }).stayed)).toBe(true);
      // Words the router reads as something else arrive in Search as they were typed: a phrase
      // in quotes kept neither its quotes on that way, and 1e3 came out as 1000.
      for (const words of ['"agent undo"', "1e3"]) {
        await page.goBack();
        await field.fill(words);
        await field.press("Enter");
        await expect.poll(() => new URL(page.url()).pathname).toBe("/search");
        const asked = page.getByRole("searchbox", { name: "Search the library" });
        await expect.poll(() => asked.inputValue(), { message: words }).toBe(words);
      }
    } finally {
      await page.close();
    }
  });

  it("keeps the kinds on one row on a phone, the chosen one in sight, and the page no wider", async () => {
    for (const name of ["encyclopedia", "encyclopedia-kind"]) {
      const page = await harness.open(named(name), "phone", "light", "ready");
      try {
        const row = page.getByRole("navigation", { name: "Kinds of page" });
        await row.waitFor();
        const drawn = await row.evaluate((el) => {
          const around = el.getBoundingClientRect();
          const chips = [...el.querySelectorAll("a")].map((chip) => chip.getBoundingClientRect());
          const chosen = el.querySelector('[aria-current="page"]')?.getBoundingClientRect();
          return {
            tops: [...new Set(chips.map((chip) => Math.round(chip.top)))].length,
            chips: chips.length,
            scrolls: el.scrollWidth > el.clientWidth,
            height: Math.round(around.height),
            chosenInSight: chosen ? chosen.left >= 0 && chosen.right <= innerWidth : false,
            pageTooWide: document.documentElement.scrollWidth - innerWidth,
          };
        });
        // The review counted eight chips in three rows over the first page.
        expect(drawn.chips, name).toBe(8);
        expect(drawn.tops, name).toBe(1);
        expect(drawn.scrolls, name).toBe(true);
        expect(drawn.height, name).toBeLessThanOrEqual(48);
        expect(drawn.chosenInSight, name).toBe(true);
        expect(drawn.pageTooWide, name).toBeLessThanOrEqual(0);
      } finally {
        await page.close();
      }
    }
  });
});

describe("Chat and the Bulletin say a thing once (#388)", () => {
  it("says a day once over its messages, and keeps who and when on one line", async () => {
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("chat"), size, "light", "ready");
      try {
        const list = page.getByRole("list", { name: "Conversation" });
        await list.getByRole("listitem").first().waitFor();
        // The review found a full date and time on every message and no day anywhere.
        expect(await list.getByRole("heading", { level: 2 }).allTextContents(), size).toEqual([
          "Yesterday",
          "Today",
        ]);
        const heads = await list.locator(".chat-author").evaluateAll((all) =>
          all.map((head) => ({
            name: head.querySelector("strong")?.textContent ?? "",
            when: head.querySelector("time")?.textContent ?? "",
            height: head.getBoundingClientRect().height,
            line: Number.parseFloat(getComputedStyle(head).lineHeight),
          })),
        );
        expect(heads.length, size).toBe(6);
        for (const head of heads) {
          expect(head.when, `${size}: ${head.name}`).toMatch(/^\d{1,2}:\d{2} [AP]M$/);
          // "The browser's agent (WebMCP)" pushed its time under it on a phone.
          expect(head.height, `${size}: ${head.name}`).toBeLessThan(head.line * 1.5);
        }
      } finally {
        await page.close();
      }
    }
  });

  it("lists a source of an answer on one line, however long its title", async () => {
    const page = await harness.open(named("chat"), "phone", "light", "ready");
    try {
      const sources = page.getByRole("list", { name: "Sources" }).first();
      const row = sources.getByRole("listitem").nth(1);
      await row.waitFor();
      const before = await row.evaluate((li) => li.getBoundingClientRect().height);
      // The review found a long title on three underlined lines.
      const drawn = await row.evaluate((li) => {
        const link = li.querySelector("a") as HTMLAnchorElement;
        link.textContent =
          "A title that goes on for much longer than a phone is wide, as the titles of saved articles often do";
        const count = li.querySelector("small") as HTMLElement;
        return {
          height: li.getBoundingClientRect().height,
          cut: link.scrollWidth > link.clientWidth,
          // What is counted beside the title stays whole, and inside the row.
          countWhole: count.scrollWidth <= count.clientWidth,
          countInside: count.getBoundingClientRect().right <= li.getBoundingClientRect().right + 1,
          tooWide: document.documentElement.scrollWidth - innerWidth,
        };
      });
      expect(drawn.height).toBe(before);
      expect(drawn.cut).toBe(true);
      expect(drawn.countWhole).toBe(true);
      expect(drawn.countInside).toBe(true);
      expect(drawn.tooWide).toBeLessThanOrEqual(0);
    } finally {
      await page.close();
    }
  });

  it("grows the field with what is written in it, to a ceiling, with no grip to drag", async () => {
    for (const size of ["desktop", "phone"] as const) {
      const page = await harness.open(named("chat"), size, "light", "ready");
      try {
        const field = page.getByLabel("Message the Librarian");
        await field.waitFor();
        const height = () => field.evaluate((el) => Math.round(el.getBoundingClientRect().height));
        const one = await height();
        // One line to begin with, as tall as the Send button beside it or a finger needs.
        expect(one, size).toBeLessThanOrEqual(48);
        expect(await field.evaluate((el) => getComputedStyle(el).resize), size).toBe("none");
        await field.fill("one\ntwo\nthree\nfour");
        const four = await height();
        expect(four, size).toBeGreaterThan(one + 40);
        // Nothing written is hidden while it fits under the ceiling.
        expect(
          await field.evaluate((el) => el.scrollHeight - el.clientHeight),
          size,
        ).toBeLessThanOrEqual(1);
        // Past the ceiling the field scrolls, and the conversation keeps its room.
        await field.fill(Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n"));
        const full = await height();
        const window = page.viewportSize()?.height ?? 0;
        expect(full, size).toBeLessThanOrEqual(Math.min(window * 0.4, 15 * 16) + 1);
        expect(await field.evaluate((el) => el.scrollHeight > el.clientHeight), size).toBe(true);
        await field.fill("");
        expect(await height(), size).toBe(one);
      } finally {
        await page.close();
      }
    }
  });

  it("keeps a card's actions on one row on a phone, and an Acquisition's title in its row's middle", async () => {
    for (const name of ["bulletin", "bulletin-recall-answer"]) {
      const page = await harness.open(named(name), "phone", "light", "ready");
      try {
        await page.locator(".bulletin-card .row-actions").first().waitFor();
        const rows = await page.locator(".bulletin-card").evaluateAll((cards) =>
          cards.map((card) => {
            const actions = [
              ...card.querySelectorAll(".row-actions button, .row-actions a"),
            ] as HTMLElement[];
            const middles = actions.map((action) => {
              const box = action.getBoundingClientRect();
              return Math.round(box.top + box.height / 2);
            });
            return {
              kind: card.getAttribute("aria-label"),
              words: actions.map((action) => action.textContent?.trim()),
              spread: middles.length ? Math.max(...middles) - Math.min(...middles) : 0,
            };
          }),
        );
        expect(rows.length, name).toBeGreaterThanOrEqual(5);
        // The review found Dismiss on a line of its own under a recall card's answer.
        expect(
          rows.filter((row) => row.spread > 4).map((row) => `${row.kind}: ${row.words.join(", ")}`),
          name,
        ).toEqual([]);
        if (name === "bulletin") {
          const acquisition = rows.find((row) => row.kind === "Acquisition");
          expect(acquisition?.words).toEqual(["Accept", "Decline", "Discuss", "Dismiss"]);
          const title = await page
            .locator(".bulletin-card > .item-row")
            .first()
            .evaluate((row) => {
              const text = document.createRange();
              text.selectNodeContents(row.querySelector("a") as HTMLAnchorElement);
              const words = text.getBoundingClientRect();
              const around = row.getBoundingClientRect();
              return { above: words.top - around.top, below: around.bottom - words.bottom };
            });
          expect(Math.abs(title.above - title.below)).toBeLessThanOrEqual(2);
        }
      } finally {
        await page.close();
      }
    }
  });
});

describe("the Library's small things (#391)", () => {
  it("opens More as a sheet from the tab bar, with only what the bars lack", async () => {
    const page = await harness.open(named("library-reading"), "phone", "light", "ready");
    try {
      // By its class: away, the sheet is hidden, and has no role to be found by.
      const sheet = page.locator("nav.sidebar");
      const box = () =>
        sheet.evaluate((el) => {
          const at = el.getBoundingClientRect();
          return {
            top: Math.round(at.top),
            bottom: Math.round(at.bottom),
            left: Math.round(at.left),
            right: Math.round(at.right),
            window: { width: innerWidth, height: innerHeight },
          };
        });
      // Away, it waits under the screen: the review found it sliding in from the left, across
      // the screen from More.
      const away = await box();
      expect(away.top).toBeGreaterThanOrEqual(away.window.height);
      await page.getByRole("button", { name: "More", exact: true }).click();
      await expect.poll(async () => (await box()).bottom).toBe(away.window.height);
      const open = await box();
      expect([open.left, open.right]).toEqual([0, open.window.width]);
      // As tall as what it holds: most of the page stays in sight behind it.
      expect(open.top).toBeGreaterThan(open.window.height * 0.4);
      const shown = await sheet.evaluate((el) =>
        [...el.querySelectorAll("a, button")]
          .filter((control) => (control as HTMLElement).offsetParent !== null)
          .map((control) => control.getAttribute("aria-label") ?? control.textContent?.trim()),
      );
      // The tab bar has the four sections, and the top bar Add and Search: none of them twice.
      expect(shown).toEqual([
        "Close menu",
        "Collections",
        "Agent design",
        "Talk: calm software",
        "Home renovation",
        "Writing desk",
        "DDavid",
      ]);
      // A press beside it closes it, as it does every sheet.
      await page.mouse.click(open.window.width / 2, 120);
      await expect.poll(async () => (await box()).top).toBeGreaterThanOrEqual(open.window.height);
    } finally {
      await page.close();
    }
  });

  it("keeps the All view's filters on one row on a phone, and draws no bar that says nothing", async () => {
    const page = await harness.open(named("library-all"), "phone", "light", "ready");
    try {
      const filters = page.locator(".all-filters");
      await filters.waitFor();
      const row = await filters.evaluate((el) => ({
        tops: [
          ...new Set(
            [...el.querySelectorAll("select")].map((f) =>
              Math.round(f.getBoundingClientRect().top),
            ),
          ),
        ].length,
        fields: el.querySelectorAll("select").length,
        scrolls: el.scrollWidth > el.clientWidth,
        height: Math.round(el.getBoundingClientRect().height),
        tooWide: document.documentElement.scrollWidth - innerWidth,
      }));
      // The review found them in two rows over the list.
      expect(row.fields).toBe(3);
      expect(row.tops).toBe(1);
      expect(row.scrolls).toBe(true);
      expect(row.height).toBeLessThanOrEqual(60);
      expect(row.tooWide).toBeLessThanOrEqual(0);
      // A bar is drawn where something was read: never an empty one, and none on a row that is
      // Done or kept as Reference (decision 820).
      const bars = await page.getByRole("list", { name: "Saved items" }).evaluate((list) =>
        [...list.querySelectorAll(".item-row")].map((item) => ({
          shelf: item.querySelector('[data-testid="shelf"]')?.textContent ?? "",
          bar: item.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow") ?? null,
        })),
      );
      expect(bars.length).toBeGreaterThan(8);
      expect(bars.filter((row) => row.bar !== null && Number(row.bar) < 10)).toEqual([]);
      expect(
        bars.filter((row) => row.bar !== null && /\bRead\b|Reference/.test(row.shelf)),
      ).toEqual([]);
      expect(bars.some((row) => row.bar !== null)).toBe(true);
    } finally {
      await page.close();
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

/** Every control on the page drawn with a dashed line, by its words or its tag (#371). */
const dashedControls = (page: Page) =>
  page.evaluate(() =>
    [
      ...document.querySelectorAll(
        'button, a, input, select, textarea, summary, label, [role="button"], [role="tab"], [role="menuitem"]',
      ),
    ]
      .filter((control) => {
        const style = getComputedStyle(control);
        const sides = ["Top", "Right", "Bottom", "Left"] as const;
        return (
          sides.some(
            (side) =>
              style[`border${side}Style`] === "dashed" &&
              Number.parseFloat(style[`border${side}Width`]) > 0,
          ) ||
          (style.outlineStyle === "dashed" && Number.parseFloat(style.outlineWidth) > 0)
        );
      })
      .map((control) => (control.textContent ?? "").trim().slice(0, 30) || control.tagName),
  );

/** Every control on the page that is filled with the pink ink, by its words or its class. */
const pinkControls = (page: Page) =>
  page.evaluate(() => {
    const probe = document.createElement("i");
    probe.style.color = "var(--pink)";
    document.body.append(probe);
    const pink = getComputedStyle(probe).color;
    probe.remove();
    return [...document.querySelectorAll('button, a.button, .chip, [role="button"]')]
      .filter((control) => getComputedStyle(control).backgroundColor === pink)
      .map((control) =>
        control.classList.contains("save-button")
          ? "Add"
          : (control.textContent ?? "").trim().slice(0, 30) || control.className,
      );
  });

/** Where the page and its title start, and which of the three layouts the page has. */
const edge = (page: Page) =>
  page.evaluate(() => {
    const root = document.querySelector(".content > :not(.visually-hidden)");
    const title = [
      ...document.querySelectorAll(".content .page-header h1, .content textarea.title-input"),
    ].find((h1) => h1.getBoundingClientRect().width > 1);
    // A title edited in place is a field: its words start inside its border and padding.
    const inset = (el: Element) => {
      if (!el.matches("textarea")) return 0;
      const field = getComputedStyle(el);
      return Number.parseFloat(field.borderLeftWidth) + Number.parseFloat(field.paddingLeft);
    };
    const content = document.querySelector(".content") as Element;
    const style = getComputedStyle(content);
    const box = content.getBoundingClientRect();
    const inner = {
      left: box.left + Number.parseFloat(style.paddingLeft),
      right: box.right - Number.parseFloat(style.paddingRight),
    };
    const at = root?.getBoundingClientRect();
    return {
      // Feeds runs its panes from edge to edge; the reader centres its text while the
      // details are closed. Every other page starts at the edge.
      kind: root?.matches(".periodicals")
        ? "panes"
        : root?.matches('.reader-page[data-details="closed"]')
          ? "text"
          : "page",
      left: at ? Math.round(at.left) : -1,
      title: title ? Math.round(title.getBoundingClientRect().left + inset(title)) : null,
      // How far the page sits from the middle of the room it has.
      offCentre: at ? Math.round(at.left - inner.left - (inner.right - at.right)) : 0,
    };
  });

interface Seen {
  /** What carries an overprint and may not: too small, or not a page's title. */
  overprint: string[];
  /** A heading that is neither a section's, a thing's name nor a label. */
  headings: string[];
  /** Every way back the screen draws. */
  backs: { name: string; text: string; round: boolean; first: boolean }[];
  /** How tall the page is. */
  tall: number;
  /** Every moment the screen names: what it says, and what it holds for a pointer and a machine. */
  times: { text: string; title: string | null; machine: string | null; lines: number }[];
  /** An item's text for reading, where the screen is the reader (#385). */
  reading: {
    /** The text's size and its column's width, in pixels. */
    size: number;
    column: number;
    /** Characters in each full line of its paragraphs. */
    lines: number[];
    /** Marks in code over a line break and indentation, and those of them that are painted. */
    gaps: number;
    painted: number;
    /** The radius of the code block's Copy button, against its height. */
    copy: { radius: number; height: number } | null;
    /** The facts under the title: what is written between them, and where each row starts. */
    meta: { written: string; rows: number; starts: number[]; title: number; cut: boolean };
  } | null;
}

/** What one screen shows of the three things this group holds the stylesheet to. */
const look = (page: Page, name: string): Promise<Seen> =>
  page.evaluate(
    ([screen]) => ({
      overprint: [...document.querySelectorAll("body *")]
        .filter((el) => {
          const style = getComputedStyle(el);
          const box = el.getBoundingClientRect();
          return (
            style.textShadow !== "none" &&
            box.width > 1 &&
            // Inherited by what is inside the title: count the one that sets it.
            getComputedStyle(el.parentElement as Element).textShadow === "none" &&
            // The membership card is a printed object with rules of its own (decision 390).
            !el.closest(".mc-section")
          );
        })
        .filter(
          (el) =>
            Number.parseFloat(getComputedStyle(el).fontSize) < 32 ||
            !el.matches(".page-header h1, textarea.title-input"),
        )
        .map(
          (el) =>
            `${screen}: ${el.tagName.toLowerCase()}.${el.className} at ${getComputedStyle(el).fontSize}`,
        ),
      headings: [...document.querySelectorAll(".content h2")]
        .filter((h2) => {
          const box = h2.getBoundingClientRect();
          return box.width > 1 && box.height > 1 && !h2.closest(".reader, .generated");
        })
        .map((h2) => {
          const style = getComputedStyle(h2);
          const size = Number.parseFloat(style.fontSize);
          const capitals = style.textTransform === "uppercase";
          // A section of a page (20), the name of a thing in a list or a card (16), or a
          // label in small capitals (11).
          const fits = capitals ? size === 11 : size === 20 || size === 16;
          return fits
            ? ""
            : `${screen}: "${(h2.textContent ?? "").trim().slice(0, 30)}" at ${size}${capitals ? " in capitals" : ""}`;
        })
        .filter(Boolean),
      backs: [...document.querySelectorAll(".content a")]
        .filter((a) => a.getBoundingClientRect().width > 1)
        .map((a) => ({
          name: a.getAttribute("aria-label") ?? "",
          text: (a.textContent ?? "").trim(),
          round: a.matches(".icon-button"),
          first: a.parentElement?.matches("nav.reader-bar") === true && !a.previousElementSibling,
        }))
        .filter((a) => a.name.startsWith("Back to") || /^[←‹<]/.test(a.text)),
      tall: document.documentElement.scrollHeight,
      times: [...document.querySelectorAll(".content time")]
        .filter((time) => time.getBoundingClientRect().width > 1)
        .map((time) => ({
          text: (time.textContent ?? "").trim(),
          title: time.getAttribute("title"),
          machine: time.getAttribute("datetime"),
          lines: time.getClientRects().length,
        })),
      reading: (() => {
        const text = document.querySelector<HTMLElement>(".reader-main .reader");
        const line = document.querySelector<HTMLElement>(".item-header .meta-line");
        const first = text?.querySelector<HTMLElement>(":scope > p");
        if (!text || !line || !first) return null;
        // Characters in every line of a paragraph but its last, which is as short as it ends.
        const lines: number[] = [];
        const range = document.createRange();
        for (const p of text.querySelectorAll(":scope > p")) {
          const rows = new Map<number, number>();
          const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const length = (node as Text).data.length;
            for (let at = 0; at < length; at++) {
              range.setStart(node, at);
              range.setEnd(node, at + 1);
              const box = range.getClientRects()[0];
              if (box) rows.set(Math.round(box.top), (rows.get(Math.round(box.top)) ?? 0) + 1);
            }
          }
          lines.push(
            ...[...rows.entries()]
              .sort(([a], [b]) => a - b)
              .map(([, count]) => count)
              .slice(0, -1),
          );
        }
        const gaps = [...text.querySelectorAll("pre mark.reader-highlight-gap")];
        const copy = text.querySelector<HTMLElement>(".reader-copy");
        const pieces = [...line.children].map((piece) => piece.getBoundingClientRect());
        const tops = [...new Set(pieces.map((box) => Math.round(box.top)))];
        return {
          size: Number.parseFloat(getComputedStyle(text).fontSize),
          column: Math.round(first.getBoundingClientRect().width * 10) / 10,
          lines,
          gaps: gaps.length,
          painted: gaps.filter((mark) => {
            const style = getComputedStyle(mark);
            return (
              style.backgroundColor !== "rgba(0, 0, 0, 0)" ||
              style.textDecorationLine !== "none" ||
              style.outlineStyle !== "none"
            );
          }).length,
          copy: copy
            ? {
                radius: Number.parseFloat(getComputedStyle(copy).borderTopLeftRadius),
                height: copy.getBoundingClientRect().height,
              }
            : null,
          meta: {
            written: line.textContent ?? "",
            rows: tops.length,
            // Where each row's first piece starts, from the line's own left edge.
            starts: tops.map(
              (top) =>
                Math.round(
                  (Math.min(
                    ...pieces.filter((box) => Math.round(box.top) === top).map((box) => box.left),
                  ) -
                    line.getBoundingClientRect().left) *
                    10,
                ) / 10,
            ),
            // Where the title starts, from where the first fact's words do.
            title: Math.round(
              (document.querySelector(".item-header h1")?.getBoundingClientRect().left ?? 0) -
                (line.querySelector("a, span")?.getBoundingClientRect().left ?? 0) -
                Number.parseFloat(getComputedStyle(line, null).getPropertyValue("--dot") || "0") *
                  Number.parseFloat(getComputedStyle(line).fontSize),
            ),
            cut: getComputedStyle(line).clipPath.startsWith("inset("),
          },
        };
      })(),
    }),
    [name],
  );

/** What the walk over every screen reads on one: the stylesheet's rules, then where it starts. */
interface Drawn extends Seen {
  dashed: string[];
  pink: string[];
  /** The app's shell is shown: the sidebar or the phone's bar. */
  shell: boolean;
  /** Where the page and its title start at three window widths, on a signed-in desktop. */
  edges: { width: number; at: Awaited<ReturnType<typeof edge>> }[];
}

/**
 * Every screen of the harness, light, in its ready state (or its first), on a desktop and on a
 * phone, a few at a time. Each screen is drawn once at each size and every group below reads that
 * drawing (#480): the reading is done first, and the window is resized for the edges last.
 */
async function everyScreen(size: "desktop" | "phone"): Promise<[name: string, seen: Drawn][]> {
  const found: [string, Drawn][] = [];
  const queue = [...SCREENS];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let screen = queue.shift(); screen; screen = queue.shift()) {
        const state = screen.states.includes("ready") ? "ready" : screen.states[0];
        if (!state) continue;
        const page = await harness.open(screen, size, "light", state);
        try {
          const seen = await look(page, screen.name);
          const dashed = size === "desktop" ? await dashedControls(page) : [];
          const pink = await pinkControls(page);
          const shell = (await page.locator(".sidebar, .topbar").count()) > 0;
          const edges: Drawn["edges"] = [];
          if (size === "desktop" && !hasSignedOutState(screen))
            for (const width of [1280, 1440, 1920]) {
              await page.setViewportSize({ width, height: 900 });
              edges.push({ width, at: await edge(page) });
            }
          found.push([screen.name, { ...seen, dashed, pink, shell, edges }]);
        } finally {
          await page.close();
        }
      }
    }),
  );
  return found.sort(([a], [b]) => a.localeCompare(b));
}

// One walk is read by several groups below: drawing each screen once for each of them kept the
// runner busy enough to time out the walks beside it (#480).
let walked:
  | Promise<
      Record<"desktop" | "phone", [string, Seen][]> & {
        drawn: Record<"desktop" | "phone", [string, Drawn][]>;
      }
    >
  | undefined;
const walk = () => {
  walked ??= (async () => {
    const desktop = await everyScreen("desktop");
    const phone = await everyScreen("phone");
    return { desktop, phone, drawn: { desktop, phone } };
  })();
  return walked;
};

describe("a dashed line means something is not here (#371)", () => {
  /**
   * Every rule of the stylesheet that draws a dashed line, with what is not there (decision 793).
   * A solid line holds what the library has; a control is never dashed, pressable or not.
   */
  const DASHED: Record<string, string> = {
    ".empty": "nothing here yet",
    ".drop-overlay": "the place a dropped file lands",
    ".drop-area": "the place a dropped file lands",
    ".card.bulletin-card[data-outcome]": "a card that left the board",
    ".chat-message.from-assistant": "a question from outside the library",
    ".chat-outside": "words from outside the library",
    '.content .reader mark.reader-highlight[data-highlight^="waiting-"], .pdf-highlight[data-highlight^="waiting-"]':
      "a highlight not sent yet",
  };

  it("is drawn only by the rules listed here", () => {
    const css = readFileSync(new URL("../src/riso.css", import.meta.url), "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    const dashed = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, , body]) => /\bdashed\b/.test(body ?? ""))
      .map(([, selector]) => (selector ?? "").trim().replace(/\s+/g, " "));
    expect(dashed.sort()).toEqual(Object.keys(DASHED).sort());
  });

  it("is never the outline of a control, on any screen", async () => {
    const { drawn } = await walk();
    const found = drawn.desktop.flatMap(([name, seen]) =>
      seen.dashed.map((control) => `${name}: ${control}`),
    );
    expect(found).toEqual([]);
  });

  it("draws a button that cannot be pressed solid and quiet, and the file button as a button", async () => {
    for (const theme of THEMES) {
      const page = await harness.open(named("add-dialog"), "desktop", theme, "ready");
      try {
        const save = page.getByRole("button", { name: "Save", exact: true });
        expect(await save.isDisabled(), theme).toBe(true);
        const drawn = await save.evaluate((button) => {
          const style = getComputedStyle(button);
          return { line: style.borderTopStyle, cursor: style.cursor, shadow: style.boxShadow };
        });
        expect(drawn, theme).toEqual({ line: "solid", cursor: "not-allowed", shadow: "none" });
        // The drop area keeps its dashes, and the button inside it reads as a button.
        expect(
          await page
            .locator(".drop-area")
            .evaluate((area) => getComputedStyle(area).borderTopStyle),
        ).toBe("dashed");
        expect(
          await page.locator(".upload").evaluate((label) => getComputedStyle(label).borderTopStyle),
        ).toBe("solid");
      } finally {
        await page.close();
      }
    }
  });

  it("gives a note a solid pink edge, the member's own mark", async () => {
    const page = await harness.open(named("reader-details"), "desktop", "light", "ready");
    try {
      const note = page.locator(".note-body").first();
      const edge = await note.evaluate((body) => {
        const style = getComputedStyle(body);
        return { line: style.borderTopStyle, colour: style.borderTopColor };
      });
      expect(edge.line).toBe("solid");
      expect(parse(edge.colour)).toEqual(await token(page, "--pink"));
    } finally {
      await page.close();
    }
  });
});

describe("pink is Add and what is the member's own (#363)", () => {
  it("fills no button but Add inside the app, and one button on the card when signed out", async () => {
    const { drawn } = await walk();
    const wrong: string[] = [];
    for (const size of ["desktop", "phone"] as const)
      for (const [name, seen] of drawn[size]) {
        // Signed out there is no Add: the card's one button is the screen's pink.
        const right = seen.shell
          ? seen.pink.every((pink) => pink === "Add")
          : seen.pink.length <= 1;
        if (!right) wrong.push(`${name}, ${size}: ${seen.pink.join(" | ")}`);
      }
    expect(wrong).toEqual([]);
  });

  it("keeps the signed-out card's button quiet while it cannot be pressed, under the pointer too", async () => {
    const page = await harness.open(named("sign-in"), "desktop", "light", "signed-out");
    try {
      const button = page.locator(".welcome button").first();
      const pink = await token(page, "--pink");
      expect(parse(await button.evaluate((b) => getComputedStyle(b).backgroundColor))).toEqual(
        pink,
      );
      await button.evaluate((b) => {
        (b as HTMLButtonElement).disabled = true;
      });
      await button.hover({ force: true });
      const drawn = await button.evaluate((b) => {
        const style = getComputedStyle(b);
        return { fill: style.backgroundColor, shadow: style.boxShadow, cursor: style.cursor };
      });
      expect(parse(drawn.fill)).not.toEqual(pink);
      expect(drawn.shadow).toBe("none");
      expect(drawn.cursor).toBe("not-allowed");
    } finally {
      await page.close();
    }
  });

  it("draws what is chosen one way: filled with the blue", async () => {
    const chosen: [screen: string, selector: string][] = [
      ["encyclopedia", ".chips.kinds .chip.filled"],
      ["periodicals-entry", '.segmented button[aria-pressed="true"]'],
      ["search", 'button.chip[aria-pressed="true"]'],
      ["activity", 'button.chip[aria-pressed="true"]'],
      ["reader-details", '.reader-rail button.chip[aria-pressed="true"]'],
    ];
    for (const theme of THEMES) {
      for (const [name, selector] of chosen) {
        const page = await harness.open(named(name), "desktop", theme, "ready");
        try {
          const drawn = await page
            .locator(selector)
            .first()
            .evaluate((chip) => {
              const style = getComputedStyle(chip);
              return { fill: style.backgroundColor, words: style.color };
            });
          const where = `${name}, ${theme}`;
          expect(parse(drawn.fill), where).toEqual(await token(page, "--action"));
          expect(parse(drawn.words), where).toEqual(await token(page, "--on-action"));
        } finally {
          await page.close();
        }
      }
    }
  });

  it("keeps a filled button's words at 4.5:1 or more, under the pointer too", async () => {
    for (const theme of THEMES) {
      // The Writing desk's New draft: the Encyclopedia's Search button, measured here first, left
      // with #387.
      const page = await harness.open(named("desk"), "desktop", theme, "ready");
      try {
        const filled = page.getByRole("button", { name: "New draft…", exact: true });
        const fills = [await filled.evaluate((b) => getComputedStyle(b).backgroundColor)];
        await filled.hover();
        fills.push(await filled.evaluate((b) => getComputedStyle(b).backgroundColor));
        expect(fills[0], theme).not.toBe(fills[1]);
        const words = parse(await filled.evaluate((b) => getComputedStyle(b).color));
        for (const fill of fills) {
          expect(contrast(words, parse(fill as string)), theme).toBeGreaterThanOrEqual(4.5);
        }
      } finally {
        await page.close();
      }
    }
  });

  it("prints links in the blue in both themes, never in pink", async () => {
    for (const theme of THEMES) {
      // The Archive ends on a link in a sentence: "Deleted items wait in Deleted…".
      const page = await harness.open(named("library-stacks"), "desktop", theme, "ready");
      try {
        const [red, , blue] = parse(
          await page
            .locator(".list-foot a")
            .first()
            .evaluate((link) => getComputedStyle(link).color),
        );
        // Blue leads in an ink, red in the pink.
        expect(blue, theme).toBeGreaterThan(red);
      } finally {
        await page.close();
      }
    }
  });
});

describe("every page starts at one left edge (#362)", () => {
  it("starts every page and its title at the same place, at three window widths", async () => {
    const starts = new Map<number, Map<number, string[]>>();
    const wrong: string[] = [];
    const { drawn } = await walk();
    for (const [name, seen] of drawn.desktop) {
      for (const { width, at } of seen.edges) {
        if (at.kind === "panes") continue;
        if (at.kind === "text") {
          if (Math.abs(at.offCentre) > 1)
            wrong.push(`${name} at ${width}: the text is ${at.offCentre} px off centre`);
          continue;
        }
        const places = starts.get(width) ?? new Map<number, string[]>();
        starts.set(width, places);
        places.set(at.left, [...(places.get(at.left) ?? []), name]);
        if (at.title !== null && at.title !== at.left)
          wrong.push(`${name} at ${width}: the title starts at ${at.title}`);
      }
    }
    expect(wrong).toEqual([]);
    for (const [width, places] of starts) {
      const seen = [...places].map(([left, names]) => `${left}: ${names.length} screens`);
      expect(seen, `${width} wide`).toHaveLength(1);
    }
    // Beside the sidebar and the page's own margin, and in the middle of a wide window.
    expect([...(starts.get(1440)?.keys() ?? [])]).toEqual([312]);
    expect([...(starts.get(1920)?.keys() ?? [])]).toEqual([498]);
  });

  it("starts the words of a title edited in place at that edge too", async () => {
    // A draft's title is a field, 10 px of border and padding wide. A Collection's name was one
    // until #389: it is a title now, and starts there like every other.
    for (const [name, fields] of [
      ["draft", 1],
      ["collection", 0],
    ] as const) {
      const page = await harness.open(named(name), "desktop", "light", "ready");
      try {
        const at = await edge(page);
        expect(await page.locator("textarea.title-input").count(), name).toBe(fields);
        expect(at.title, name).toBe(at.left);
        expect(at.left, name).toBe(312);
      } finally {
        await page.close();
      }
    }
  });

  it("keeps two widths: one to read at, and a wide one for a page with a second column", async () => {
    const widths = new Map<number, string[]>();
    for (const name of [
      "library-reading",
      "encyclopedia",
      "encyclopedia-page",
      "chat",
      "bulletin",
      "collections",
      "search",
      "activity",
      "membership",
      "desk",
      "reader-details",
    ]) {
      const page = await harness.open(named(name), "desktop", "light", "ready");
      try {
        await page.setViewportSize({ width: 1920, height: 900 });
        const width = await page
          .locator(".content > :not(.visually-hidden)")
          .first()
          .evaluate((root) => Math.round(root.getBoundingClientRect().width));
        widths.set(width, [...(widths.get(width) ?? []), name]);
      } finally {
        await page.close();
      }
    }
    expect([...widths.keys()].sort((a, b) => a - b)).toEqual([760, 1180]);
  });
});

describe("a title edited in place stays a title on a touch screen (#359)", () => {
  it("draws a Collection's name and a draft's title at a title's size on a phone and an iPad", async () => {
    // The rule that keeps the iPhone from zooming into a field (16px) once caught a Collection's
    // name, which is a title to read since #389. A draft's title is still a field: a size
    // smaller on a phone, and still a title.
    for (const [name, title, least] of [
      ["collection", ".page-header h1", { phone: 28, tablet: 32, desktop: 32 }],
      ["draft", "textarea.title-input", { phone: 20, tablet: 28, desktop: 28 }],
    ] as const) {
      for (const size of ["phone", "tablet", "desktop"] as const) {
        const page = await harness.open(named(name), size, "light", "ready");
        try {
          const drawn = await page.locator(title).evaluate((element) => ({
            size: Number.parseFloat(getComputedStyle(element).fontSize),
            height: element.getBoundingClientRect().height,
          }));
          expect(drawn.size, `${name} on a ${size}`).toBeGreaterThanOrEqual(least[size]);
          if (size !== "desktop" && name === "draft")
            expect(drawn.height, `${name} on a ${size}`).toBeGreaterThanOrEqual(44);
        } finally {
          await page.close();
        }
      }
    }
  });
});

describe("type sizes are tokens, and metadata steps back by its ink (#372)", () => {
  const stylesheet = () =>
    readFileSync(new URL("../src/riso.css", import.meta.url), "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );

  it("sets every font size from a type token, or as an em of the text around it", () => {
    const css = stylesheet();
    const tokens = new Set(
      [...css.matchAll(/(--text-[a-z-]+)\s*:/g)].map(([, name]) => name ?? ""),
    );
    // The scale (decision 796). A size that fits none of these is a new decision, not a new number.
    expect([...tokens].sort()).toEqual(
      [
        "--text-overline",
        "--text-meta",
        "--text-small",
        "--text-label",
        "--text-body",
        "--text-title",
        "--text-prose",
        "--text-reading",
        "--text-reading-l",
        "--text-heading",
        "--text-display-s",
        "--text-display-m",
        "--text-display-l",
      ].sort(),
    );
    const wrong: string[] = [];
    const used = new Set<string>();
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      for (const [, property, value] of (body ?? "").matchAll(
        /(?:^|[;\s])(font-size|font)\s*:\s*([^;]+);/g,
      )) {
        const size = (value ?? "").trim();
        const token = size.match(/var\((--text-[a-z-]+)\)/)?.[1];
        if (token) used.add(token);
        const fits =
          property === "font"
            ? size === "inherit" || (token !== undefined && tokens.has(token))
            : (token !== undefined && tokens.has(token) && size === `var(${token})`) ||
              /^\d*\.?\d+em$/.test(size);
        if (!fits) wrong.push(`${(selector ?? "").trim().replace(/\s+/g, " ")}: ${size}`);
      }
    }
    expect(wrong).toEqual([]);
    // And none is kept that nothing uses.
    expect([...tokens].filter((name) => !used.has(name))).toEqual([]);
  });

  it("prints metadata in an ink a title stands 1.6 to 1 above, still readable on paper", async () => {
    for (const theme of THEMES) {
      const page = await harness.open(named("library-reading"), "desktop", theme, "ready");
      try {
        const ink = await token(page, "--ink");
        const muted = await token(page, "--ink-muted");
        expect(contrast(ink, muted), `${theme}: a title against metadata`).toBeGreaterThanOrEqual(
          1.6,
        );
        for (const surface of ["--paper", "--paper-raised"]) {
          expect(
            contrast(muted, await token(page, surface)),
            `${theme}: metadata on ${surface}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
        // What the owner sees: a row's title and the line under it.
        const row = await page
          .locator(".lib-row")
          .first()
          .evaluate((li) => {
            const title = li.querySelector(".item-title") as Element;
            const meta = li.querySelector(".meta") as Element;
            return {
              title: getComputedStyle(title).color,
              meta: getComputedStyle(meta).color,
              weight: Number(getComputedStyle(meta).fontWeight),
            };
          });
        expect(contrast(parse(row.title), parse(row.meta)), theme).toBeGreaterThanOrEqual(1.6);
        expect(row.weight, `${theme}: metadata is not bold`).toBeLessThanOrEqual(500);
      } finally {
        await page.close();
      }
    }
  });

  it("keeps small type off the phone: little of a page is under 13 pixels", async () => {
    // The review counted 45 to 68% of these pages' characters under 13px on a phone.
    for (const name of ["library-reading", "encyclopedia", "activity", "periodicals", "bulletin"]) {
      const page = await harness.open(named(name), "phone", "light", "ready");
      try {
        const share = await page.evaluate(() => {
          let small = 0;
          let all = 0;
          const walker = document.createTreeWalker(
            document.querySelector(".content") as Element,
            NodeFilter.SHOW_TEXT,
          );
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const parent = node.parentElement;
            const length = (node.textContent ?? "").trim().length;
            if (!parent || !length) continue;
            const box = parent.getBoundingClientRect();
            if (box.width < 2 || box.height < 2) continue;
            all += length;
            if (Number.parseFloat(getComputedStyle(parent).fontSize) < 13) small += length;
          }
          return all ? small / all : 0;
        });
        expect(share, name).toBeLessThan(0.1);
      } finally {
        await page.close();
      }
    }
  });

  it("sizes a heading inside text that is read by the text, none smaller than a deeper one", async () => {
    const page = await harness.open(named("reader-article"), "desktop", "light", "ready");
    try {
      const sizes = await page.evaluate(() => {
        const reader = document.querySelector(".content .reader") as HTMLElement;
        const size = (tag: string) => {
          const probe = document.createElement(tag);
          probe.textContent = "A heading";
          reader.append(probe);
          const px = Number.parseFloat(getComputedStyle(probe).fontSize);
          probe.remove();
          return px;
        };
        return {
          text: Number.parseFloat(getComputedStyle(reader).fontSize),
          headings: ["h2", "h3", "h4", "h5", "h6"].map(size),
        };
      });
      expect(sizes.text).toBe(19);
      const [h2, h3, h4, h5, h6] = sizes.headings as [number, number, number, number, number];
      expect(h2).toBeGreaterThan(h3);
      expect(h3).toBeGreaterThanOrEqual(sizes.text);
      expect(h4).toBeLessThanOrEqual(h3);
      expect(Math.min(h4, h5, h6)).toBeGreaterThanOrEqual(16);
    } finally {
      await page.close();
    }
  });
});

describe("the stylesheet keeps the design system's word (#383)", () => {
  it("draws no blur and no soft shadow", () => {
    const css = readFileSync(new URL("../src/riso.css", import.meta.url), "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    expect(css).not.toMatch(/backdrop-filter|blur\(/);
    const soft = [...css.matchAll(/box-shadow\s*:\s*([^;]+);/g)]
      .map(([, value]) => (value ?? "").trim())
      .filter((value) => {
        if (value === "none" || /^var\(--offset(-selected)?\)$/.test(value)) return false;
        // x, y, then blur: a hard shadow has none, or 0.
        const lengths = value.match(/-?\d*\.?\d+(px)?(?=\s|$)/g) ?? [];
        return lengths.length < 2 || Number.parseFloat(lengths[2] ?? "0") !== 0;
      });
    expect(soft).toEqual([]);
  });

  it("keeps the overprint for a page's title at display size, on every screen", async () => {
    const screens = await walk();
    for (const size of ["desktop", "phone"] as const)
      expect(
        screens[size].flatMap(([, seen]) => seen.overprint),
        size,
      ).toEqual([]);
  });

  it("has one section heading and one label, and no heading in capitals between them", async () => {
    const { desktop } = await walk();
    expect(desktop.flatMap(([, seen]) => seen.headings)).toEqual([]);
  });

  it("goes back one way: the round arrow that opens a page's bar", async () => {
    const { desktop } = await walk();
    const backs = desktop.flatMap(([name, seen]) => seen.backs.map((a) => `${name}: ${a.name}`));
    const wrong = desktop.flatMap(([name, seen]) =>
      seen.backs
        .filter((a) => !a.name.startsWith("Back to") || !a.round || !a.first)
        .map((a) => `${name}: ${a.name || a.text}`),
    );
    expect(wrong).toEqual([]);
    // An item, an Encyclopedia page, a Collection, a draft and an entry all have one.
    for (const place of ["the Library", "the Encyclopedia", "Collections", "the Writing desk"])
      expect(
        backs.some((back) => back.endsWith(`Back to ${place}`)),
        place,
      ).toBe(true);
  });

  it("says every date and age one way, with the exact moment behind it (#380)", async () => {
    // The review found "Dec 9, 2026, 7:00 AM", "12/11/2026" and "12/7/2026, 9:00:00 AM" in one
    // app. An age is relative for a week, then a day; a row under a day's heading says its time.
    const FORMS =
      /^(just now|\d+ (min|h|d) ago|[A-Z][a-z]{2} \d{1,2}(, \d{4})?|\d{1,2}:\d{2} [AP]M)$/;
    const screens = await walk();
    for (const size of ["desktop", "phone"] as const) {
      const times = screens[size].flatMap(([name, seen]) =>
        seen.times.map((time) => ({ name, ...time })),
      );
      expect(
        times.filter((time) => !FORMS.test(time.text)).map((time) => `${time.name}: ${time.text}`),
        size,
      ).toEqual([]);
      expect(
        times
          .filter((time) => !time.title || Number.isNaN(Date.parse(time.machine ?? "")))
          .map((time) => `${time.name}: ${time.text}`),
        size,
      ).toEqual([]);
      // "Change rows break in the middle of a date" (#387): a date stays on one line.
      expect(
        times.filter((time) => time.lines > 1).map((time) => `${time.name}: ${time.text}`),
        size,
      ).toEqual([]);
      // The Library, Feeds, the Bulletin, Chat, the Encyclopedia, the Writing desk, the
      // activity log and the Librarian's runs all say when.
      for (const place of [
        "library-reading",
        "periodicals",
        "bulletin",
        "chat",
        "encyclopedia",
        "encyclopedia-page",
        "desk",
        "activity",
        "membership-runs",
      ])
        expect(
          times.some((time) => time.name === place),
          `${size}: ${place}`,
        ).toBe(true);
    }
  });

  it("sets an article in lines of 60 to 70 characters, at each size the reader may choose (#385)", async () => {
    // The review counted the lines of the 680-pixel column: they ran to 79 characters on average,
    // and the design system asks for 60 to 70.
    const { desktop, phone } = await walk();
    const reading = (screens: [string, Seen][], name: string) => {
      const seen = screens.find(([screen]) => screen === name)?.[1].reading;
      if (!seen) throw new Error(`${name} shows no text for reading`);
      return seen;
    };
    const mean = (lines: number[]) => lines.reduce((sum, n) => sum + n, 0) / lines.length;
    const article = reading(desktop, "reader-article");
    expect(article.size).toBe(19);
    expect(article.column).toBe(570);
    expect(article.lines.length).toBeGreaterThan(30);
    expect(mean(article.lines)).toBeGreaterThanOrEqual(60);
    expect(mean(article.lines)).toBeLessThanOrEqual(70);
    // With its details open the text keeps its column.
    expect(reading(desktop, "reader-details").column).toBe(570);
    // Large, in wide lines: the column grows with the text, so a line holds as much as today's
    // 680 pixels did at 19, about 80 characters, which is what "wide" is asked for.
    const large = reading(desktop, "reader-text");
    expect(large.size).toBe(22);
    expect(large.column).toBeCloseTo(787.6, 0);
    expect(mean(large.lines)).toBeGreaterThan(74);
    expect(mean(large.lines)).toBeLessThan(84);
    // On a phone the column is the window: the size is the reader's, and no line is made longer.
    expect(reading(phone, "reader-text").size).toBe(22);
    expect(reading(phone, "reader-text").column).toBe(reading(phone, "reader-article").column);
  });

  it("marks code and not the room before it, and draws Copy as a pill (#385)", async () => {
    const { desktop } = await walk();
    const seen = desktop.find(([screen]) => screen === "reader-article")?.[1].reading;
    // The demo article's highlight runs over three lines of code: two breaks with indentation.
    expect(seen?.gaps).toBeGreaterThanOrEqual(2);
    expect(seen?.painted).toBe(0);
    expect(seen?.copy?.radius).toBeGreaterThanOrEqual((seen?.copy?.height ?? 0) / 2);
  });

  it("never ends or begins a row of an item's facts with a dot (#385)", async () => {
    const screens = await walk();
    for (const size of ["desktop", "phone"] as const) {
      const seen = screens[size].find(([screen]) => screen === "reader-article")?.[1].reading;
      if (!seen) throw new Error("the reader shows no facts");
      // No dot is written: each is drawn before its fact, and the line is cut where a row's first
      // dot falls, so every row starts with words, under the title's first letter.
      expect(seen.meta.written, size).not.toContain("·");
      expect(seen.meta.cut, size).toBe(true);
      expect(seen.meta.starts, size).toEqual(seen.meta.starts.map(() => 0));
      expect(Math.abs(seen.meta.title), size).toBeLessThanOrEqual(1);
    }
    // On the phone the four facts take two rows; on the review's phone the first ended in a dot.
    expect(
      screens.phone.find(([screen]) => screen === "reader-article")?.[1].reading?.meta.rows,
    ).toBe(2);
  });

  it("keeps the reader's bar inside a phone 320 pixels wide, and a PDF's inside any phone (#385)", async () => {
    // The review's 320-pixel phone scrolled sideways under the bar, and a PDF's bar, with its
    // region capture, ran 50 pixels past a phone of 390.
    const sideways = async (path: string, width?: number) => {
      const page = await harness.open(
        { name: path, path, states: ["ready"] },
        "phone",
        "light",
        "ready",
        async (page) => {
          if (width) await page.setViewportSize({ width, height: 700 });
        },
      );
      try {
        await page.locator("nav.reader-bar").waitFor();
        return await page.evaluate(() => {
          const bar = document.querySelector("nav.reader-bar") as HTMLElement;
          const edge = bar.getBoundingClientRect().right;
          return {
            page: document.documentElement.scrollWidth - innerWidth,
            past: Math.max(
              0,
              ...[...bar.children].map((el) => Math.round(el.getBoundingClientRect().right - edge)),
            ),
            buttons: [...bar.querySelectorAll(":scope > button")].map((b) =>
              (b.textContent ?? "").trim(),
            ),
          };
        });
      } finally {
        await page.close();
      }
    };
    expect(await sideways("/items/a1", 320)).toEqual({
      page: 0,
      past: 0,
      buttons: ["Mark as read", "Details"],
    });
    expect(await sideways("/items/a1", 375)).toEqual({
      page: 0,
      past: 0,
      buttons: ["Mark as read", "Details"],
    });
    // From 390 pixels both moves are in the bar, each on one line.
    expect(await sideways("/items/a1", 390)).toEqual({
      page: 0,
      past: 0,
      buttons: ["Mark as read", "Archive", "Details"],
    });
    expect(await sideways("/items/p1")).toEqual({
      page: 0,
      past: 0,
      buttons: ["Mark as read", "Archive", "Details"],
    });
  });

  it("gives a highlight in the details its words and one More button (#385)", async () => {
    // The review counted three outlined pills under every highlight, all the time, and Delete
    // weighed the same as the others.
    const page = await harness.open(named("reader-details"), "desktop", "light", "ready");
    try {
      const rows = await page.evaluate(() =>
        [...document.querySelectorAll(".reader-rail li.mark-row")].map((row) =>
          [...row.querySelectorAll("button")]
            .filter((button) => button.getClientRects().length > 0)
            .map((button) =>
              button.classList.contains("quote-link")
                ? "the quote"
                : (button.getAttribute("aria-label") ?? (button.textContent ?? "").trim()),
            ),
        ),
      );
      expect(rows.length).toBeGreaterThanOrEqual(2);
      for (const row of rows) expect(row).toEqual(["the quote", "More for this highlight"]);
      // Delete is in the menu, last and marked as the one that cannot be taken back lightly.
      await page.getByRole("button", { name: "More for this highlight" }).first().click();
      const menu = await page.evaluate(() =>
        [...document.querySelectorAll(".reader-rail .menu-items > button")].map((button) => ({
          name: (button.textContent ?? "").trim(),
          danger: button.classList.contains("danger"),
        })),
      );
      expect(menu.at(-1)).toEqual({ name: "Delete highlight", danger: true });
      expect(menu.filter((entry) => entry.danger && entry.name !== "Remove note")).toHaveLength(1);
    } finally {
      await page.close();
    }
  });

  it("finds a Collection by name where a library has more than the details show (#385)", async () => {
    // The review's details listed every Collection as a chip: fine for three, not for thirty.
    // The demo library here has eleven, and "ag" was typed.
    const page = await harness.open(named("reader-collections"), "desktop", "light", "ready");
    try {
      const seen = () =>
        page.evaluate(() => {
          const rail = document.querySelector(".reader-rail") as HTMLElement;
          const form = rail.querySelector(".chip-form") as HTMLElement;
          return {
            chips: [...rail.querySelectorAll("button.chip")]
              .filter((chip) => chip.getClientRects().length > 0)
              .map((chip) => (chip.textContent ?? "").trim()),
            said: (rail.querySelector(".chip-count")?.textContent ?? "").trim(),
            // The picker is part of the details, not a layer over them.
            inFlow: getComputedStyle(form).position === "static",
          };
        });
      expect(await seen()).toEqual({
        chips: ["Agent design", "Agents at work"],
        said: "",
        inFlow: true,
      });
      // With nothing typed: the item's own Collection and what the Librarian suggests, and a
      // count of the rest instead of a chip for each.
      await page.getByRole("textbox", { name: "Find or name a Collection" }).fill("");
      const idle = await seen();
      expect(idle.chips.length).toBeLessThan(11);
      expect(idle.chips).toContain("Agent design");
      expect(idle.said).toBe(`${11 - idle.chips.length} more. Type a name to find one.`);
    } finally {
      await page.close();
    }
  });

  it("gives a video a page's width, and keeps the transcript in sight under the player (#385)", async () => {
    // The review's player was held to the text's column, and everything about the video (the
    // player, the transcript's status, the scenes) stayed in place over the transcript.
    const page = await harness.open(named("reader-video"), "desktop", "light", "ready");
    try {
      const seen = () =>
        page.evaluate(() => {
          const box = (selector: string) =>
            (document.querySelector(selector) as HTMLElement).getBoundingClientRect();
          const media = document.querySelector(".reader-media") as HTMLElement;
          return {
            page: Math.round(box(".reader-page").width),
            text: Math.round(box('[data-testid="reader"]').width),
            player: Math.round(box(".video-frame").height),
            held: [...media.children].map((child) => child.className),
            under: Math.round(innerHeight - media.getBoundingClientRect().bottom),
            top: Math.round(media.getBoundingClientRect().top),
            window: innerHeight,
          };
        });
      const start = await seen();
      expect(start.page).toBe(760);
      expect(start.text).toBe(570);
      expect(start.held).toEqual(["video-frame", "capture-actions"]);
      // Scrolled into the transcript, the player stays under the bar, and at least two fifths
      // of the window are the transcript's.
      await page.evaluate(() => scrollTo(0, 500));
      const read = await seen();
      expect(read.top).toBeLessThanOrEqual(60);
      expect(read.under).toBeGreaterThanOrEqual(read.window * 0.4);
      // A low window: the player gives way, never more than about half of the height.
      await page.setViewportSize({ width: 1440, height: 620 });
      const low = await seen();
      expect(low.player).toBeLessThanOrEqual(low.window * 0.48 + 1);
      // The scenes are rows: no bullet, the times in a column of their own, each a plain link.
      const scenes = await page.evaluate(() =>
        [...document.querySelectorAll(".visual-notes > li")].map((row) => {
          const time = row.querySelector("button") as HTMLElement;
          const words = row.querySelector("span") as HTMLElement;
          const style = getComputedStyle(time);
          return {
            bullet: getComputedStyle(row).listStyleType,
            framed: style.borderTopWidth !== "0px" || style.backgroundColor !== "rgba(0, 0, 0, 0)",
            time: Math.round(time.getBoundingClientRect().right),
            words: Math.round(words.getBoundingClientRect().left),
          };
        }),
      );
      expect(scenes.length).toBeGreaterThanOrEqual(3);
      for (const scene of scenes) {
        expect(scene).toEqual({ ...scenes[0], bullet: "none", framed: false });
        expect(scene.words).toBeGreaterThan(scene.time);
      }
    } finally {
      await page.close();
    }
  });

  it("keeps every part of Membership under 3,500 pixels, with the one way back on a phone (#368)", async () => {
    // The review measured one page of 8,329 pixels. The demo profile has 63 interests.
    const screens = await walk();
    const parts = (size: "desktop" | "phone") =>
      screens[size].filter(([name]) => name.startsWith("membership"));
    for (const size of ["desktop", "phone"] as const) {
      // The card, and the seven other parts (the account's part is drawn four times).
      expect(parts(size).length, size).toBeGreaterThanOrEqual(11);
      expect(
        parts(size)
          .filter(([, seen]) => seen.tall >= 3500)
          .map(([name, seen]) => `${name}: ${seen.tall}`),
        size,
      ).toEqual([]);
    }
    // Beside the list of parts nothing leads back; on a phone a part is a page, with the arrow.
    expect(parts("desktop").flatMap(([, seen]) => seen.backs)).toEqual([]);
    for (const [name, seen] of parts("phone"))
      expect(seen.backs, name).toEqual(
        name === "membership"
          ? []
          : [{ name: "Back to Membership", text: "", round: true, first: true }],
      );
  });
});
