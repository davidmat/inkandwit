// @vitest-environment node
/**
 * Touch sizes (decision 788, #359). Where the pointer is a finger, every control answers a press
 * over 44 by 44 pixels or more, and no control's area is cut short by its neighbour's. The test
 * opens every screen of the screens harness as a phone and as an iPad both ways up, and presses
 * around each control as a finger would: it asks the browser what is under each point, so an
 * area grown by `::after` counts, and one covered by another control does not.
 *
 * Not measured, because they are not there to be pressed: a control under a dialog, a sheet, a
 * menu or a bar; one in a closed `details`; one that takes no pointer. A link in a sentence is
 * text (WCAG 2.5.8's inline exception): it is as tall as its line, and a citation's number takes
 * a finger's width around its figure.
 */
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SCREENS, type Screen, type SIZES, startHarness } from "../screens/harness.ts";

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

type Size = keyof typeof SIZES;
const TOUCHED: Size[] = ["phone", "tablet", "tablet-landscape"];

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
  // A notice, at the foot of the page for a few seconds (decision 827).
  ".notice-card",
].join(", ");

/** The controls on the page a 44 pixel finger cannot hit, each with what stopped it. */
function unreachable(page: Page): Promise<string[]> {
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

describe.concurrent("every control takes a finger (#359)", () => {
  for (const screen of SCREENS) {
    it(`${screen.name}: 44 by 44 or more on a phone and an iPad, and nothing scrolls sideways`, async () => {
      const findings: string[] = [];
      for (const size of TOUCHED) {
        // Every state on the phone; the iPad shares the rules, so its first state says enough.
        for (const state of size === "phone" ? screen.states : screen.states.slice(0, 1)) {
          const page = await harness.open(screen, size, "light", state);
          try {
            const sideways = await page.evaluate(
              () => document.documentElement.scrollWidth - innerWidth,
            );
            if (sideways > 0) findings.push(`${size} ${state}: the page is ${sideways}px too wide`);
            for (const miss of await unreachable(page)) findings.push(`${size} ${state}: ${miss}`);
          } finally {
            await page.close();
          }
        }
      }
      expect(findings).toEqual([]);
    });
  }
});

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
      const done = await page.getByRole("button", { name: "Done", exact: true }).boundingBox();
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
