/**
 * What the design and UX review of December 2026 measured (#356), kept from slipping back. Each
 * test draws screens of the screens harness in Chromium and measures what the owner sees: the
 * colours as painted, where a menu lands, what the tab is called. axe (`walk.ts`) checks
 * text contrast; it does not measure a bar against its track, a focus ring against the surface
 * behind it, or a placeholder.
 *
 * Each area of the app has a file of its own here. This one holds what they share.
 *
 * The tests of a file run a few at a time, so one that polls takes its `expect` from the test
 * (`async ({ expect }) =>`): the imported one no longer knows which test is asking.
 */
import type { Page } from "playwright";
import { afterAll, beforeAll, vi } from "vitest";
import { SCREENS, type Screen, startHarness } from "../../screens/harness.ts";

// A test that walks every screen at two sizes shares the runner with the other harness tests.
vi.setConfig({ testTimeout: 300_000 });

/** The screens harness for one file of tests, started before them. Each file has a port of its own. */
export function designHarness(port: number) {
  let harness: Awaited<ReturnType<typeof startHarness>>;
  beforeAll(async () => {
    harness = await startHarness(port);
  }, 120_000);
  afterAll(async () => {
    await harness?.close();
  });
  const open: typeof harness.open = (...drawn) => harness.open(...drawn);
  return { open };
}

export const THEMES = ["light", "dark"] as const;

export function named(name: string): Screen {
  const screen = SCREENS.find((s) => s.name === name);
  if (!screen) throw new Error(`No screen named ${name}`);
  return screen;
}

export type Rgba = [number, number, number, number];

/** A computed colour, `rgb(r, g, b)` or `rgba(r, g, b, a)`, as numbers. */
export function parse(colour: string): Rgba {
  const parts = colour.match(/[\d.]+/g)?.map(Number);
  if (!colour.startsWith("rgb") || !parts || parts.length < 3)
    throw new Error(`Not an rgb colour: ${colour}`);
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
}

/** `top` printed over `under`, by its alpha. */
export function over(top: Rgba, under: Rgba): Rgba {
  const mix = (i: 0 | 1 | 2) => top[i] * top[3] + under[i] * (1 - top[3]);
  return [mix(0), mix(1), mix(2), 1];
}

/** WCAG's contrast ratio between two opaque colours. */
export function contrast(a: Rgba, b: Rgba): number {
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
export async function token(page: Page, name: string): Promise<Rgba> {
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
