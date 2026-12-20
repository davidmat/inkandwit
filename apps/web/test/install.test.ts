// @vitest-environment node
/**
 * The installable app in a browser (epic #131, part 1; decisions 520 to 522), on the screens
 * harness: the manifest's shortcuts open their screens, every screen can be left with the app's
 * own controls and keeps them clear of a phone's safe areas, and a change of screen cross-fades
 * except under "reduce motion" and in the harness.
 *
 * An installed app's window has no browser bar, so no Back button and no address bar: the walk
 * counts only the app's own controls. Chromium cannot be put in `display-mode: standalone` from
 * Playwright; the layout does not depend on it, and the phone's safe areas, which do change the
 * layout, are set through the DevTools protocol (an iPhone's notch and home indicator).
 */
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SHORTCUTS } from "../manifest.ts";
import { hasSignedOutState, SCREENS, type Screen, startHarness } from "../screens/harness.ts";

vi.setConfig({ testTimeout: 180_000 });

const INSETS = { top: 47, bottom: 34, left: 0, right: 0 };

let harness: Awaited<ReturnType<typeof startHarness>>;

beforeAll(async () => {
  harness = await startHarness(5196);
}, 120_000);

afterAll(async () => {
  await harness?.close();
});

const screen = (path: string): Screen => ({ name: path, path, states: ["ready"] });

describe("the manifest's shortcuts", () => {
  const expected: Record<string, (page: Page) => Promise<void>> = {
    "/share": async (page) => {
      await expect(page.getByRole("dialog").count()).resolves.toBe(1);
      await expect(page.getByRole("dialog").getByRole("textbox").count()).resolves.toBe(1);
    },
    "/search": async (page) => {
      await expect(page.getByRole("searchbox").count()).resolves.toBe(1);
    },
    "/chat": async (page) => {
      await expect(page.getByLabel("Message the Librarian").count()).resolves.toBe(1);
    },
    "/periodicals": async (page) => {
      await expect(
        page.getByRole("heading", { name: "Periodicals", level: 1 }).count(),
      ).resolves.toBe(1);
    },
  };

  for (const shortcut of SHORTCUTS) {
    it(`${shortcut.name} opens its screen`, async () => {
      const check = expected[shortcut.url];
      expect(check, shortcut.url).toBeDefined();
      for (const size of ["desktop", "phone"] as const) {
        const page = await harness.open(screen(shortcut.url), size, "light", "ready");
        try {
          await check?.(page);
        } finally {
          await page.close();
        }
      }
    });
  }

  it("Add ends on the Library when the dialog closes", async () => {
    const page = await harness.open(screen("/share"), "phone", "light", "ready");
    try {
      await page.getByRole("dialog").waitFor();
      await page.keyboard.press("Escape");
      await page.waitForURL((url) => url.pathname === "/");
      expect(await page.getByRole("dialog").count()).toBe(0);
    } finally {
      await page.close();
    }
  });
});

/**
 * What a person can reach on the page: controls in view that nothing covers. An exit is a link to
 * another screen of the app, or a button that closes what is open; each exit is marked so a test
 * can press it.
 */
async function reachable(page: Page) {
  return page.evaluate(() => {
    const controls = document.querySelectorAll<HTMLElement>(
      "a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex='-1'])",
    );
    const found: { label: string; y: number; exit: number | null }[] = [];
    let exits = 0;
    for (const el of controls) {
      el.removeAttribute("data-exit");
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
      const at = document.elementFromPoint(x, y);
      if (!at || !(el === at || el.contains(at))) continue;
      const label = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim();
      let exit = false;
      if (el instanceof HTMLAnchorElement) {
        const url = new URL(el.href, location.href);
        exit = url.origin === location.origin && url.pathname !== location.pathname;
      } else if (el.tagName === "BUTTON") {
        exit = /^(close|cancel|back|done)\b/i.test(label);
      }
      if (exit) el.setAttribute("data-exit", String(exits));
      // Where a tap lands: the middle of the control (a tall field may scroll under a bar).
      found.push({
        label: `${el.tagName.toLowerCase()} "${label.slice(0, 40)}"`,
        y,
        exit: exit ? exits++ : null,
      });
    }
    return found;
  });
}

/** What a person would touch on the page: its middle and the tab bar's place, and the scroll. */
async function covering(page: Page) {
  return page.evaluate(() => {
    const at = (x: number, y: number) => {
      const el = document.elementFromPoint(x, y);
      return el
        ? `${el.tagName.toLowerCase()}${el.className ? `.${String(el.className).replace(/ /g, ".")}` : ""}`
        : "nothing";
    };
    const app = document.querySelector(".app");
    return [
      `at ${location.pathname}`,
      `middle: ${at(innerWidth / 2, innerHeight / 2)}`,
      `bottom: ${at(24, innerHeight - 50)}`,
      `scrolled ${Math.round(scrollX)},${Math.round(scrollY)}`,
      `drawer ${app?.getAttribute("data-drawer") ?? "none"}`,
      `dialogs ${document.querySelectorAll("[role='dialog']").length}`,
    ].join(", ");
  });
}

/** Where the page is: its path, how many dialogs are open, and whether the phone's drawer is. */
const whereAmI = (page: Page) =>
  page.evaluate(() => ({
    path: location.pathname,
    dialogs: document.querySelectorAll("[role='dialog']").length,
    drawer: document.querySelector(".app")?.getAttribute("data-drawer") ?? null,
  }));

/** Presses the first exit, and says whether the page left the screen or closed what was open. */
async function leave(page: Page): Promise<boolean> {
  const before = await whereAmI(page);
  await page.locator("[data-exit='0']").click();
  return page
    .waitForFunction(
      (was) =>
        location.pathname !== was.path ||
        document.querySelectorAll("[role='dialog']").length < was.dialogs ||
        // More's drawer closed: on a phone it holds less than the tab bar's sections (decision 850).
        (was.drawer === "open" && !document.querySelector(".app[data-drawer='open']")),
      before,
      { timeout: 5_000 },
    )
    .then(
      () => true,
      () => false,
    );
}

/**
 * A panel beside what it is about (a highlight's, decision 362) has no Close of its own (decision
 * 835): a press on the page beside it puts it away. Presses there, as a finger or a pointer
 * would, and says whether the panel went.
 */
async function pressBeside(page: Page, touch: boolean): Promise<boolean> {
  const before = await whereAmI(page);
  const point = await page.evaluate(() => {
    const panel = document.querySelector(".floating.popover[role='dialog']");
    if (!panel) return null;
    const box = panel.getBoundingClientRect();
    for (const y of [box.top - 60, box.bottom + 60, box.top - 140, box.bottom + 140]) {
      for (const x of [innerWidth / 2, 48, innerWidth - 48]) {
        if (y < 0 || y >= innerHeight) continue;
        const at = document.elementFromPoint(x, y);
        // Plain page: not the panel, and nothing that does something of its own when pressed.
        if (at && !panel.contains(at) && !at.closest("a, button, mark, input, textarea, nav"))
          return { x, y };
      }
    }
    return null;
  });
  if (!point) return false;
  if (touch) await page.touchscreen.tap(point.x, point.y);
  else await page.mouse.click(point.x, point.y);
  return page
    .waitForFunction(
      (was) => document.querySelectorAll("[role='dialog']").length < was.dialogs,
      before,
      { timeout: 5_000 },
    )
    .then(
      () => true,
      () => false,
    );
}

describe("in an installed app's window", () => {
  const signedIn = SCREENS.filter((s) => !hasSignedOutState(s));

  for (const shown of signedIn) {
    it(`${shown.name} can be left with the app's own controls, clear of the safe areas`, async () => {
      for (const size of ["desktop", "phone"] as const) {
        const page = await harness.open(
          shown,
          size,
          "light",
          shown.states[0] ?? "ready",
          async (p) => {
            if (size !== "phone") return;
            const cdp = await p.context().newCDPSession(p);
            await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: INSETS });
          },
        );
        try {
          let controls = await reachable(page);
          let exits = controls.filter((c) => c.exit !== null);
          // A phone that scrolled to a highlight has put its bars away (decision 789), and the
          // highlight's panel has no Close: a press beside it closes it, and the first scroll
          // back up brings the bar with the way back.
          if (exits.length === 0 && (await page.locator(".popover[role='dialog']").count()) > 0) {
            expect(
              await pressBeside(page, size === "phone"),
              `${size}: a press beside the panel`,
            ).toBe(true);
            await page.mouse.wheel(0, -200);
            // The bar slides back in: wait until it has an exit in reach and stands still.
            const height = page.viewportSize()?.height ?? 0;
            await expect
              .poll(async () => {
                const now = await reachable(page);
                return (
                  now.some((c) => c.exit !== null) &&
                  now.every((c) => c.y >= INSETS.top && c.y <= height - INSETS.bottom)
                );
              })
              .toBe(true);
            controls = await reachable(page);
            exits = controls.filter((c) => c.exit !== null);
          }
          // When no way out is found, say what the page showed: this check has failed now and then
          // in CI on a reader screen on the phone, with no exit at all, and never locally (#209).
          expect(
            exits.length,
            `${size}: a control that leaves ${shown.path}${exits.length ? "" : ` (${await covering(page)}; in reach: ${controls.map((c) => c.label).join(", ") || "nothing"})`}`,
          ).toBeGreaterThan(0);
          if (size === "phone") {
            const height = page.viewportSize()?.height ?? 0;
            const unsafe = controls.filter((c) => c.y < INSETS.top || c.y > height - INSETS.bottom);
            expect(
              unsafe.map((c) => c.label),
              `${size}: controls under the notch or the home indicator`,
            ).toEqual([]);
          }
          expect(await leave(page), `${size}: ${exits[0]?.label} leaves ${shown.name}`).toBe(true);
        } finally {
          await page.close();
        }
      }
    });
  }

  it("would catch a screen with no way out", async () => {
    // The Add dialog covers the app; without its Close button nothing in reach leaves it.
    const page = await harness.open(
      SCREENS.find((s) => s.name === "add-shortcut") as Screen,
      "phone",
      "light",
      "ready",
    );
    try {
      expect((await reachable(page)).filter((c) => c.exit !== null).length).toBeGreaterThan(0);
      await page.evaluate(() => {
        for (const button of document.querySelectorAll("[role='dialog'] button")) {
          if (
            /^(close|cancel)/i.test(button.getAttribute("aria-label") ?? button.textContent ?? "")
          )
            button.remove();
        }
      });
      expect((await reachable(page)).filter((c) => c.exit !== null)).toEqual([]);
    } finally {
      await page.close();
    }
  });
});

describe("a change of screen", () => {
  /** Records the view transitions the page starts, by their types. */
  const record = async (page: Page) => {
    await page.addInitScript(() => {
      const calls: unknown[] = [];
      (window as unknown as { transitions: unknown[] }).transitions = calls;
      const start = document.startViewTransition?.bind(document);
      if (!start) return;
      document.startViewTransition = ((arg: unknown) => {
        calls.push(typeof arg === "function" ? "plain" : (arg as { types?: string[] }).types);
        return start(arg as ViewTransitionUpdateCallback);
      }) as typeof document.startViewTransition;
    });
  };
  const transitions = (page: Page) =>
    page.evaluate(() => (window as unknown as { transitions: unknown[] }).transitions);

  async function go(options: { harness: boolean; reduce: boolean }) {
    const page = await harness.open(screen("/"), "desktop", "light", "ready", async (p) => {
      if (!options.harness)
        await p.addInitScript(() => localStorage.setItem("screens.transitions", "on"));
      if (options.reduce) await p.emulateMedia({ reducedMotion: "reduce" });
      await record(p);
    });
    // A change of the search alone is not a change of screen.
    await page
      .getByRole("link", { name: /^Stacks/ })
      .first()
      .click();
    await page.waitForURL((url) => url.search.includes("stacks"));
    await page.getByRole("link", { name: "Encyclopedia" }).first().click();
    await page.waitForURL((url) => url.pathname === "/encyclopedia");
    await page.waitForTimeout(300);
    const started = await transitions(page);
    await page.close();
    return started;
  }

  it("cross-fades the main pane", async () => {
    expect(await go({ harness: false, reduce: false })).toEqual([["screen"]]);
  });

  it('does not under "reduce motion"', async () => {
    expect(await go({ harness: false, reduce: true })).toEqual([]);
  });

  it("does not in the screens harness", async () => {
    expect(await go({ harness: true, reduce: false })).toEqual([]);
  });
});
