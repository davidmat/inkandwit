/**
 * A walk over every page of the portal (#747), as `apps/web/test/walk.ts` is for the web app. Each
 * page is drawn on the stand-in's demo data as a desktop, a tablet and a phone, in both themes:
 * axe against WCAG 2.2 A and AA, no page wider than its window, one press of Tab to the link that
 * skips the menu, and where the pointer is a finger every control 44 by 44 pixels (decision 788)
 * and every field at 16 pixels, under which iOS zooms the page to it.
 *
 * `PAGES` is held against the routes, so a new page needs its line here.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";
import { app } from "../../src/index";
import { library, newContext, open, PORTAL, usePortal } from "./portal";

usePortal();

/** Every page of the portal by its route, with an address of it in the demo data. */
const PAGES: Record<string, string> = {
  "/": "/",
  "/members": "/members",
  "/members/:id": "/members/m2",
  "/members/:id/remove": "/members/m2/remove",
  "/invites": "/invites",
  "/requests": "/requests",
  "/requests/decline": "/requests/decline?id=req-1",
  "/sign-up": "/sign-up",
  "/reports": "/reports",
  "/reports/:id": "/reports/rep-2",
  "/data-requests": "/data-requests",
  "/messages": "/messages",
  "/fair-use": "/fair-use",
  "/statistics": "/statistics",
  "/app-health": "/app-health",
  "/jobs": "/jobs",
  "/jobs/:job": "/jobs/periodicals",
  "/integrations": "/integrations",
  "/models": "/models",
  "/models/progress": "/models/progress",
  "/feeds": "/feeds",
  "/feeds/:id": "/feeds/feed-2",
  "/shared-work": "/shared-work",
  "/stores": "/stores",
  "/iphone-app": "/iphone-app",
  "/app-review": "/app-review",
  "/audit": "/audit",
};
/** The door: what is no page of the portal's frame. */
const DOOR = ["/health", "/sign-in", "/auth", "/signed-out"];

/** What is known to fail, by page and the finding's first words, with the issue that fixes it. */
const KNOWN: { page: string; finding: string; issue: number }[] = [];

const SIZES = {
  desktop: { viewport: { width: 1440, height: 900 }, touch: false },
  tablet: { viewport: { width: 820, height: 1180 }, touch: true },
  phone: { viewport: { width: 390, height: 844 }, touch: true },
} as const;

const AXE = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

/** axe's findings, one line each. The portal's policy lets no script in, so it is evaluated. */
async function violations(page: Page): Promise<string[]> {
  await page.evaluate(AXE);
  return page.evaluate(`axe
    .run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } })
    .then((result) => result.violations.flatMap((v) => v.nodes.map((n) =>
      v.id + " " + n.target.join(" ") + ": " + (n.failureSummary || "").replace(/\\s+/g, " "))))`);
}

/** The page's width against its window's, and what sticks out. */
const sideways = (page: Page): Promise<string[]> =>
  page.evaluate(`(() => {
    const wide = document.documentElement;
    return wide.scrollWidth > wide.clientWidth
      ? ["the page is " + wide.scrollWidth + " wide in a window of " + wide.clientWidth]
      : [];
  })()`);

/**
 * The controls a finger cannot hit: under 44 by 44 pixels where they answer, which is asked of
 * the browser point by point, so that one cut short by its neighbour is found too. A link in a
 * sentence is text (WCAG 2.5.8's exception), and a closed `details` holds nothing to press.
 */
const unreachable = (page: Page): Promise<string[]> =>
  page.evaluate(`(() => {
    const TARGET = 44;
    const out = [];
    const inSentence = (el) => {
      if (el.tagName !== "A" || getComputedStyle(el).display !== "inline") return false;
      let block = el.parentElement;
      while (block && getComputedStyle(block).display.startsWith("inline")) block = block.parentElement;
      const others = [...block.querySelectorAll("a, button")].reduce(
        (text, link) => text.replace(link.textContent, " "), block.textContent);
      return others.trim().split(/\\s+/).filter(Boolean).length >= 3;
    };
    const seen = new Set();
    for (const found of document.querySelectorAll("button, a[href], input:not([type=hidden]), select, textarea, summary")) {
      if (found.matches(".skip") || found.disabled) continue;
      if (!found.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true })) continue;
      const label = found.matches("[type=checkbox], [type=radio]") ? found.closest("label") : null;
      const el = label || found;
      if (seen.has(el) || inSentence(el)) continue;
      seen.add(el);
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const box = [...el.getClientRects()].sort((a, b) => b.width * b.height - a.width * a.height)[0];
      if (!box || !box.width || !box.height) continue;
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      const mine = (px, py) => {
        const hit = document.elementFromPoint(px, py);
        return hit !== null && (hit === el || el.contains(hit));
      };
      const reach = (dx, dy) => {
        let n = 0;
        while (n < TARGET && mine(x + dx * (n + 1), y + dy * (n + 1))) n++;
        return n;
      };
      const wide = mine(x, y) ? reach(-1, 0) + reach(1, 0) + 1 : 0;
      const tall = mine(x, y) ? reach(0, -1) + reach(0, 1) + 1 : 0;
      if (wide < TARGET || tall < TARGET)
        out.push("touch: " + el.tagName.toLowerCase() + " \\"" +
          (el.getAttribute("aria-label") || el.textContent || el.name || "").trim().slice(0, 40) +
          "\\" answers " + wide + " by " + tall);
    }
    scrollTo(0, 0);
    return out;
  })()`);

/** In a table drawn as blocks, what stands under a value's label and not beside it. */
const underLabels = (page: Page): Promise<string[]> =>
  page.evaluate(`[...document.querySelectorAll("table.stacked td[data-label]")]
    .filter((cell) => {
      const words = document.createRange();
      words.selectNodeContents(cell);
      const from = cell.getBoundingClientRect().left + 112;
      return [...words.getClientRects()].some((box) => box.width && box.left < from);
    })
    .map((cell) => "label: " + cell.dataset.label + " has words under it: " + cell.textContent.trim().slice(0, 40))`);

/** Fields set in letters so small that a phone zooms the page to them. */
const smallFields = (page: Page): Promise<string[]> =>
  page.evaluate(`[...document.querySelectorAll("input:not([type=hidden], [type=checkbox], [type=radio]), select, textarea")]
    .filter((field) => parseFloat(getComputedStyle(field).fontSize) < 16)
    .map((field) => "field: " + field.name + " is set at " + getComputedStyle(field).fontSize)`);

/** Enough accounts for a long table, one of each kind and one with a name of no mercy. */
function manyMembers() {
  const member = library.membersList[1];
  if (!member) throw new Error("the stand-in has a second member");
  for (let i = library.membersList.length; i < 30; i++)
    library.membersList.push({
      ...member,
      id: `more-${i}`,
      name: i === 5 ? "Wolfeschlegelsteinhausenbergerdorff-Featherstonehaugh" : `Member ${i}`,
      email: `member.${i}@example.test`,
      ...(i % 7 === 0 ? { state: "paused" as const } : {}),
    });
}

describe("every page of the portal", () => {
  it("has its line in the walk", () => {
    const pages = app.routes
      .filter(({ method, path }) => method === "GET" && !path.includes("*") && !DOOR.includes(path))
      .map(({ path }) => path);
    expect([...new Set(pages)].sort()).toEqual(Object.keys(PAGES).sort());
  });

  it("is found wrong when it is", async () => {
    await newContext({ viewport: SIZES.phone.viewport, hasTouch: true, isMobile: true });
    const page = await (await open()).context().newPage();
    await page.setContent(`<!doctype html><html lang="en"><title>Wrong</title>
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <main><h1>Wrong</h1><img src="data:,"><button>Small</button>
      <label>Name <input name="small" style="font-size: 14px; height: 50px; width: 90px"></label>
      <p style="width: 900px">Wide</p></main></html>`);
    expect((await violations(page)).join()).toContain("image-alt");
    expect(await unreachable(page)).toEqual([expect.stringContaining('button "Small"')]);
    expect(await smallFields(page)).toEqual(["field: small is set at 14px"]);
    expect(await sideways(page)).toHaveLength(1);
  });

  for (const [size, { viewport, touch }] of Object.entries(SIZES))
    for (const colorScheme of ["light", "dark"] as const)
      it(`can be read and used: ${size}, ${colorScheme}`, { timeout: 120_000 }, async () => {
        await newContext({ viewport, colorScheme, hasTouch: touch, isMobile: size === "phone" });
        manyMembers();
        const page = await open();
        const found: string[] = [];
        for (const [route, path] of Object.entries(PAGES)) {
          await page.goto(`${PORTAL}${path}`);
          const heading = page.getByRole("heading", { level: 1 });
          await heading.waitFor();
          const here = await sideways(page);
          if (size === "phone" && ((await heading.boundingBox())?.y ?? 999) > 150)
            here.push("the heading is not on the first 150 pixels");

          // The first stop is the link that skips the menu, and it lands in the page.
          await page.keyboard.press("Tab");
          const first = await page.evaluate("document.activeElement.textContent.trim()");
          await page.keyboard.press("Enter");
          const at = await page.evaluate("document.activeElement.id");
          if (first !== "Skip to the page" || at !== "main")
            here.push(`Tab and Enter: "${first}" leads to "${at}"`);

          // With everything that is folded away open, the menu of a phone included.
          await page.evaluate(
            `document.querySelectorAll("main details").forEach((folded) => { folded.open = true; })`,
          );
          if (touch) here.push(...(await unreachable(page)), ...(await smallFields(page)));
          if (size === "phone") here.push(...(await underLabels(page)));
          await page.evaluate(`document.querySelector("details.menu").open = true`);
          here.push(...(await violations(page)));
          // The menu is the same on every page: pressed once.
          if (touch && route === "/")
            here.push(...(await unreachable(page)).filter((line) => !line.includes(" answers 0 ")));
          found.push(...here.map((line) => `${route}: ${line}`));
        }
        const known = (line: string) =>
          KNOWN.some((k) => line.startsWith(`${k.page}: ${k.finding}`));
        expect(found.filter((line) => !known(line))).toEqual([]);
      });
});
