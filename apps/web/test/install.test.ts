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
 *
 * The walk over every signed-in screen, which leaves each with the app's own controls, is in
 * `walk.ts` (#480).
 */
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SHORTCUTS } from "../manifest.ts";
import { SCREENS, type Screen, startHarness } from "../screens/harness.ts";
import { reachable } from "./walk.ts";

vi.setConfig({ testTimeout: 180_000 });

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

describe("in an installed app's window", () => {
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
    // The address changes first; the fade starts once the page's code and its data are there.
    await page.getByRole("heading", { name: "Encyclopedia", level: 1 }).waitFor();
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
