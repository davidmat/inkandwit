// @vitest-environment node
/**
 * Contrast and keyboard on every screen (milestone 15, decision 306). The screen harness draws
 * each screen on the fixtures, phone and desktop, light and dark, in each of its states; axe
 * checks it against WCAG 2.1 A and AA, which includes text contrast (4.5:1, 3:1 for large text).
 * On each screen, Tab is then walked from the top: the first stop is the skip link where the shell
 * is shown, and every stop is a visible element with a focus ring.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SCREENS, SIZES, startHarness } from "../screens/harness.ts";

// A screen is drawn in each of its states, phone and desktop, light and dark, and axe reads each:
// sixteen pages for the Library. On the busy runner that took 128 seconds of the 180 it had, then
// all of them, so it has the room `touch.test.ts` has.
vi.setConfig({ testTimeout: 300_000 });

const AXE = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

let harness: Awaited<ReturnType<typeof startHarness>>;

beforeAll(async () => {
  harness = await startHarness(5197);
}, 120_000);

afterAll(async () => {
  await harness?.close();
});

/** axe's findings on the page, one line each: rule, element and its summary. */
async function violations(page: Page): Promise<string[]> {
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

/** Walks Tab from the top of the page and describes each stop. */
async function tabStops(page: Page, count: number) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const stops: { label: string; visible: boolean; ring: boolean }[] = [];
  for (let i = 0; i < count; i++) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const ring =
        (style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) > 0) ||
        style.boxShadow !== "none";
      return {
        label: `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40)}"`,
        visible: box.width > 0 && box.height > 0 && style.visibility !== "hidden",
        ring,
      };
    });
    if (!stop) break;
    stops.push(stop);
  }
  return stops;
}

describe.concurrent("every screen", () => {
  for (const screen of SCREENS) {
    it(`${screen.name}: no contrast or WCAG findings, and a keyboard path with focus rings`, async () => {
      const findings: string[] = [];
      for (const size of Object.keys(SIZES) as (keyof typeof SIZES)[]) {
        for (const theme of ["light", "dark"] as const) {
          for (const state of screen.states) {
            const page = await harness.open(screen, size, theme, state);
            try {
              for (const v of await violations(page))
                findings.push(`${size} ${theme} ${state}: ${v}`);
              if (size === "desktop" && state === screen.states[0]) {
                const stops = await tabStops(page, 12);
                if (state !== "signed-out" && !screen.act) {
                  expect(stops[0]?.label, "the first Tab stop").toMatch(/Skip to content/);
                }
                for (const stop of stops) {
                  expect(stop.visible, `${theme}: ${stop.label} is visible`).toBe(true);
                  expect(stop.ring, `${theme}: ${stop.label} shows a focus ring`).toBe(true);
                }
              }
            } finally {
              await page.close();
            }
          }
        }
      }
      expect(findings).toEqual([]);
    });
  }
});
