/**
 * The walk over every screen of the screens harness (decision 293), shared by `walk-*.test.ts`
 * (#480). Each screen is drawn once for each size, theme and state, and every check that wants
 * that drawing reads the same page, so a screen costs one set of drawings, not one for each check.
 * The screens are dealt into parts, one test file each, so a new screen adds its time to one file.
 *
 * Contrast and keyboard (milestone 15, decision 306): each screen, phone, iPad both ways up and
 * desktop, light and dark, in each of its states; axe checks it against WCAG 2.1 A and AA, which
 * includes text contrast (4.5:1, 3:1 for large text). On the desktop, Tab is then walked from the
 * top: the first stop is the skip link where the shell is shown, and every stop is a visible
 * element with a focus ring.
 *
 * Touch sizes (decision 788, #359). Where the pointer is a finger, every control answers a press
 * over 44 by 44 pixels or more, and no control's area is cut short by its neighbour's. The walk
 * reads every screen as a phone (each state) and as an iPad both ways up (its first state), and
 * presses around each control as a finger would: it asks the browser what is under each point, so
 * an area grown by `::after` counts, and one covered by another control does not.
 *
 * Not measured, because they are not there to be pressed: a control under a dialog, a sheet, a
 * menu or a bar; one in a closed `details`; one that takes no pointer. A link in a sentence is
 * text (WCAG 2.5.8's inline exception): it is as tall as its line, and a citation's number takes
 * a finger's width around its figure.
 *
 * Larger text (decision 1653, #967). Each screen is drawn once more on a phone whose browser has its
 * text set to 20 px, and does not scroll sideways there.
 *
 * In an installed app's window (epic #131, decisions 520 to 522) every signed-in screen can be
 * left with the app's own controls, which stay clear of a phone's safe areas. That check presses
 * and scrolls, and a phone's safe areas are set before the page loads, so it draws its own pages.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  hasSignedOutState,
  SCREENS,
  type Screen,
  SIZES,
  startHarness,
} from "../screens/harness.ts";

type Harness = Awaited<ReturnType<typeof startHarness>>;
type Size = keyof typeof SIZES;

const AXE = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

/** axe's findings on the page, one line each: rule, element and its summary. */
export async function violations(page: Page): Promise<string[]> {
  await page.addScriptTag({ content: AXE });
  return page.evaluate(async (tags) => {
    const axe = (window as unknown as { axe: { run: (...a: unknown[]) => Promise<AxeResult> } })
      .axe;
    interface AxeResult {
      violations: {
        id: string;
        nodes: { target: string[]; failureSummary?: string }[];
      }[];
    }
    const result = await axe.run(document, { runOnly: { type: "tag", values: tags } });
    return result.violations.flatMap((v) =>
      v.nodes.map(
        (n) => `${v.id} ${n.target.join(" ")}: ${(n.failureSummary ?? "").replace(/\s+/g, " ")}`,
      ),
    );
  }, TAGS);
}

/**
 * Walks Tab (or Shift+Tab) from where the focus is not, and describes each stop. A stop is covered
 * when nothing of it can be seen: every point asked of it belongs to something else, as a link
 * that came to rest behind a bar that stays in place (#962).
 */
export async function tabStops(page: Page, count: number, key: "Tab" | "Shift+Tab" = "Tab") {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const stops: { label: string; visible: boolean; ring: boolean; covered: string | null }[] = [];
  for (let i = 0; i < count; i++) {
    await page.keyboard.press(key);
    const stop = await page.evaluate((overlays) => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const ring =
        (style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) > 0) ||
        style.boxShadow !== "none";
      // A control that is drawn by its label (a choice's radio) is not itself there to be seen.
      const drawn = box.width > 2 && box.height > 2 && style.opacity !== "0";
      let covered: string | null = null;
      if (drawn) {
        const seen = [...el.getClientRects()].some((line) =>
          [0.1, 0.5, 0.9].some((x) =>
            [0.1, 0.5, 0.9].some((y) => {
              const at = document.elementFromPoint(
                line.left + line.width * x,
                line.top + line.height * y,
              );
              if (at && (el.contains(at) || at.contains(el))) return true;
              // A layer over the page on purpose: a menu a screen was opened with stays open here,
              // because this walk does not begin in it.
              if (at?.closest(overlays)) return true;
              covered = at ? `${at.tagName.toLowerCase()}.${at.className}` : "the window's edge";
              return false;
            }),
          ),
        );
        if (seen) covered = null;
      }
      return {
        covered,
        label: `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40)}"`,
        visible: box.width > 0 && box.height > 0 && style.visibility !== "hidden",
        ring,
      };
    }, OVERLAYS);
    if (!stop) break;
    stops.push(stop);
  }
  return stops;
}

export const TOUCHED: Size[] = ["phone", "tablet", "tablet-landscape"];

/**
 * The layers the app puts over a page on purpose. A new kind of overlay needs a line here, or the
 * controls it covers are reported as unreachable.
 */
const OVERLAYS = [
  '[role="dialog"]',
  ".dialog-backdrop",
  ".menu-items",
  // The phone's drawer and the scrim behind it.
  ".scrim",
  '.app[data-drawer="open"] .sidebar',
  // The reader's details, a sheet over the text below 1280 pixels (decision 753).
  '[data-details="open"] .reader-rail',
  // What a picture in a text offers, beside it or, on a phone, over a part of it (decision 1675).
  '.popover[aria-label="Image"]',
  // A notice, at the foot of the page for a few seconds (decision 827).
  ".notice-card",
  // The panel beside what is selected in a text: pressing anywhere else puts it away (#928).
  ".floating.popover",
].join(", ");

/** The controls on the page a 44 pixel finger cannot hit, each with what stopped it. */
export function unreachable(page: Page): Promise<string[]> {
  return page.evaluate((overlays) => {
    const TARGET = 44;
    const name = (el: Element) => {
      const classes =
        typeof el.className === "string" ? el.className.split(/\s+/).filter(Boolean).join(".") : "";
      return `${el.tagName.toLowerCase()}${classes ? `.${classes}` : ""}`;
    };
    /** A link in running text: its line holds three words or more that are not links. */
    const inSentence = (el: HTMLElement) => {
      if (el.tagName !== "A" || getComputedStyle(el).display !== "inline") return false;
      let block = el.parentElement;
      while (block && getComputedStyle(block).display.startsWith("inline"))
        block = block.parentElement;
      if (!block) return false;
      let words = 0;
      const count = (node: Node) => {
        for (const child of node.childNodes) {
          if (child.nodeType === Node.TEXT_NODE)
            words += (child.textContent ?? "").trim().split(/\s+/).filter(Boolean).length;
          else if (child instanceof HTMLElement && !child.matches("a, button")) count(child);
        }
      };
      count(block);
      return words >= 3;
    };
    /**
     * What lies over the page on purpose (a dialog, a sheet, a menu, the phone's drawer): a
     * control under one of these is not there to be pressed now. Anything else that covers a
     * control, such as a sticky bar or a positioned card, is reported.
     */
    const inLayerOver = (hit: Element, el: Element) => {
      const layer = hit.closest(overlays);
      return layer !== null && !layer.contains(el);
    };

    const misses: string[] = [];
    const seen = new Set<Element>();
    const controls = document.querySelectorAll<HTMLElement>(
      'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="menuitem"], [role="switch"]',
    );
    for (const found of controls) {
      let el = found;
      const style = getComputedStyle(el);
      if (style.pointerEvents === "none") continue;
      if (el.closest(".visually-hidden, [inert]") || el.matches(".skip-link")) continue;
      if (!el.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true })) continue;
      if ((el as HTMLButtonElement).disabled) continue;
      // A box, a radio button or a file field in a label: the label is what is pressed.
      const label =
        el.closest("label") ??
        (el.id ? document.querySelector<HTMLElement>(`label[for="${CSS.escape(el.id)}"]`) : null);
      if (label && el.matches('input[type="checkbox"], input[type="radio"], input[type="file"]'))
        el = label;
      if (seen.has(el)) continue;
      seen.add(el);
      if (el.getClientRects().length === 0 || inSentence(el)) continue;
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      // A link that wraps is pressed on one of its lines: the largest.
      const box = [...el.getClientRects()].sort(
        (a, b) => b.width * b.height - a.width * a.height,
      )[0];
      if (!box || box.width === 0 || box.height === 0) continue;
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      /** What is pressed at a point other than the control: nothing when it is the control. */
      const other = (px: number, py: number): Element | "edge" | null => {
        if (px < 0 || py < 0 || px >= innerWidth || py >= innerHeight) return "edge";
        const hit = document.elementFromPoint(px, py);
        if (!hit) return "edge";
        if (hit === el || el.contains(hit)) return null;
        if (label && (hit === label || label.contains(hit))) return null;
        return hit;
      };
      const middle = other(x, y);
      // Under a dialog, a sheet, a menu or the drawer: not there to be pressed now.
      if (middle && middle !== "edge" && inLayerOver(middle, el)) continue;
      const about = `<${name(el)} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 30)}"> ${Math.round(box.width)}x${Math.round(box.height)}`;
      if (middle) {
        misses.push(`${about} is under ${middle === "edge" ? "the edge" : name(middle)}`);
        continue;
      }
      /** How far the control answers from its middle in one direction, up to the target. */
      const reach = (dx: number, dy: number) => {
        for (let n = 1; n <= TARGET; n++) {
          const hit = other(x + dx * n, y + dy * n);
          if (!hit) continue;
          // Such a layer hides what is beyond it: nothing to say about that.
          if (hit !== "edge" && inLayerOver(hit, el)) return { far: TARGET, by: "" };
          return { far: n - 1, by: hit === "edge" ? "the edge" : name(hit) };
        }
        return { far: TARGET, by: "" };
      };
      const left = reach(-1, 0);
      const right = reach(1, 0);
      const up = reach(0, -1);
      const down = reach(0, 1);
      const wide = left.far + right.far + 1;
      const tall = up.far + down.far + 1;
      if (wide < TARGET)
        misses.push(`${about} answers ${wide} wide, between ${left.by} and ${right.by}`);
      if (tall < TARGET)
        misses.push(`${about} answers ${tall} tall, between ${up.by} and ${down.by}`);
    }
    return misses;
  }, OVERLAYS);
}

export const INSETS = { top: 47, bottom: 34, left: 0, right: 0 };

/**
 * What a person can reach on the page: controls in view that nothing covers. An exit is a link to
 * another screen of the app, or a button that closes what is open; each exit is marked so a test
 * can press it.
 */
export async function reachable(page: Page) {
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
export async function covering(page: Page) {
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
export const whereAmI = (page: Page) =>
  page.evaluate(() => ({
    path: location.pathname,
    dialogs: document.querySelectorAll("[role='dialog']").length,
    drawer: document.querySelector(".app")?.getAttribute("data-drawer") ?? null,
  }));

/** Presses the first exit, and says whether the page left the screen or closed what was open. */
export async function leave(page: Page): Promise<boolean> {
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
export async function pressBeside(page: Page, touch: boolean): Promise<boolean> {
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

/** A signed-in screen can be left with the app's own controls, clear of a phone's safe areas. */
async function wayOut(harness: Harness, shown: Screen) {
  for (const size of ["desktop", "phone"] as const) {
    const page = await harness.open(shown, size, "light", shown.states[0] ?? "ready", async (p) => {
      if (size !== "phone") return;
      const cdp = await p.context().newCDPSession(p);
      await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: INSETS });
    });
    try {
      let controls = await reachable(page);
      let exits = controls.filter((c) => c.exit !== null);
      // A phone that scrolled to a highlight has put its bars away (decision 789), and the
      // highlight's panel has no Close: a press beside it closes it, and the first scroll
      // back up brings the bar with the way back.
      if (exits.length === 0 && (await page.locator(".popover[role='dialog']").count()) > 0) {
        expect(await pressBeside(page, size === "phone"), `${size}: a press beside the panel`).toBe(
          true,
        );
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
}

/**
 * The screens of one part. Screens are dealt by their number of drawings, the largest first, each
 * to the part with the fewest so far, so the parts take about the same time.
 */
export function part(index: number, parts: number): Screen[] {
  const load = Array.from({ length: parts }, () => 0);
  const dealt = Array.from({ length: parts }, () => [] as Screen[]);
  const order = SCREENS.map((screen, at) => ({ screen, at })).sort(
    (a, b) => b.screen.states.length - a.screen.states.length || a.at - b.at,
  );
  for (const { screen } of order) {
    const lightest = load.indexOf(Math.min(...load));
    dealt[lightest]?.push(screen);
    load[lightest] = (load[lightest] ?? 0) + screen.states.length + 1;
  }
  return dealt[index - 1] ?? [];
}

/** Walks the screens of one part, on a harness of its own at `port`. */
export function walk(index: number, parts: number, port: number) {
  // A screen is drawn in each of its states at four sizes in two themes, and twice more for the
  // way out: dozens of pages for a screen with many states. On the busy runner one screen took up
  // to three minutes in the accessibility walk alone (#480).
  vi.setConfig({ testTimeout: 600_000 });

  let harness: Harness;
  beforeAll(async () => {
    harness = await startHarness(port);
  }, 120_000);
  afterAll(async () => {
    await harness?.close();
  });

  if (index === 1)
    it("deals every screen of the harness to one part, and only one", () => {
      const dealt = Array.from({ length: parts }, (_, at) => part(at + 1, parts)).flat();
      expect(dealt.map((screen) => screen.name).sort()).toEqual(
        SCREENS.map((screen) => screen.name).sort(),
      );
    });

  describe.concurrent(`every screen, part ${index} of ${parts}`, () => {
    for (const screen of part(index, parts)) {
      it(`${screen.name}: no WCAG findings, a keyboard path with focus rings, 44 by 44 for a finger, nothing sideways, and a way out`, async () => {
        const wcag: string[] = [];
        const keyboard: string[] = [];
        const touch: string[] = [];
        for (const size of Object.keys(SIZES) as Size[]) {
          for (const theme of ["light", "dark"] as const) {
            for (const state of screen.states) {
              const page = await harness.open(screen, size, theme, state);
              try {
                // Every state on the phone; the iPad shares the rules, so its first state says
                // enough. Read first: the keyboard's walk below moves focus and may scroll.
                if (
                  theme === "light" &&
                  TOUCHED.includes(size) &&
                  (size === "phone" || state === screen.states[0])
                ) {
                  const sideways = await page.evaluate(
                    () => document.documentElement.scrollWidth - innerWidth,
                  );
                  if (sideways > 0)
                    touch.push(`${size} ${state}: the page is ${sideways}px too wide`);
                  for (const miss of await unreachable(page))
                    touch.push(`${size} ${state}: ${miss}`);
                }
                for (const v of await violations(page))
                  wcag.push(`${size} ${theme} ${state}: ${v}`);
                if (size === "desktop" && state === screen.states[0]) {
                  const stops = await tabStops(page, 12);
                  if (
                    state !== "signed-out" &&
                    !screen.act &&
                    !/Skip to content/.test(stops[0]?.label ?? "")
                  )
                    keyboard.push(
                      `${theme}: the first Tab stop is ${stops[0]?.label ?? "nothing"}`,
                    );
                  for (const stop of stops) {
                    if (!stop.visible) keyboard.push(`${theme}: ${stop.label} is not visible`);
                    if (!stop.ring) keyboard.push(`${theme}: ${stop.label} shows no focus ring`);
                    if (stop.covered)
                      keyboard.push(`${theme}: ${stop.label} is behind ${stop.covered}`);
                  }
                }
              } finally {
                await page.close();
              }
            }
          }
        }
        // With the browser's text a quarter larger (decision 1653) a phone's page still fits it.
        const larger = await harness.open(
          screen,
          "phone",
          "light",
          screen.states[0] ?? "ready",
          undefined,
          20,
        );
        try {
          const sideways = await larger.evaluate(
            () => document.documentElement.scrollWidth - innerWidth,
          );
          if (sideways > 0) touch.push(`phone, text at 20 px: the page is ${sideways}px too wide`);
        } finally {
          await larger.close();
        }
        expect(wcag, "contrast and WCAG findings").toEqual([]);
        expect(keyboard, "the keyboard's path").toEqual([]);
        expect(touch, "touch sizes and sideways scroll").toEqual([]);
        if (!hasSignedOutState(screen)) await wayOut(harness, screen);
      });
    }
  });
}
