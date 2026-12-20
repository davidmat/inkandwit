/**
 * Draws the Chrome Web Store listing's images into store/ (decision 503): the store icon, three
 * screenshots of the extension at work on a demo page, and the small promo tile. The screenshots
 * run the built extension in headless Chromium against the tests' stand-in API, so they show the
 * extension as it is. Run with `pnpm --filter @library/extension store-assets` and commit the
 * files; set PLAYWRIGHT_CHROMIUM_PATH if Playwright's Chromium is missing.
 */

import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright";
import { markSvg } from "../../../scripts/icons.ts";
import { clickSave, drawnHighlights, launch, serve } from "../test/browser.ts";

const here = dirname(fileURLToPath(import.meta.url));

/** Riso tokens (docs/design/riso-tokens.json). */
const PAPER = "#f7f3ea";
const INK = "#1f3fb0";
const PLATE = "#2f5ae0";

/** The drawn "ink & wit" wordmark (docs/brand.md, decision 581). */
const WORDMARK = `data:image/svg+xml;base64,${readFileSync(join(here, "../../../docs/design/wordmark.svg")).toString("base64")}`;

const MARK = (rounded = true) =>
  `data:image/svg+xml;base64,${Buffer.from(markSvg({ rounded, halftone: true, scale: 1 })).toString("base64")}`;

/** An essay written for these pictures; no real site is shown. */
const ARTICLE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Keeping what you read</title>
<style>
  body { margin: 0; background: #fffdf8; color: #222; font: 17px/1.6 Georgia, "Times New Roman", serif; }
  header { border-bottom: 1px solid #e6e0d2; padding: 10px 28px; font: 600 13px system-ui, sans-serif; color: #6b6458; letter-spacing: .04em; text-transform: uppercase; }
  article { max-width: 540px; margin: 0 auto; padding: 22px 24px 60px; }
  h1 { font-size: 30px; line-height: 1.15; margin: 0 0 6px; }
  .byline { font: 13px system-ui, sans-serif; color: #6b6458; margin-bottom: 18px; }
  p { margin: 0 0 14px; }
</style></head>
<body><header>Field Notes · Essays</header>
<main><article>
<h1>Keeping what you read</h1>
<div class="byline">An essay on commonplace books · 8 min read</div>
<p>For centuries readers kept commonplace books: a notebook of passages worth returning to, copied out by hand and arranged under headings of their own.</p>
<p>The habit was never about storage. Copying a passage out <em>slowed the reader down</em> long enough to decide why it mattered, and the headings turned scattered reading into something closer to a map.</p>
<p>A good library of saved pages can do the same work, if saving is quick enough to do in the moment and the passages you mark come back when they are useful again.</p>
<p>The test of a reading system is not how much it holds but how often it hands you the right page at the right time.</p>
</article></main></body></html>`;

async function screenshots(): Promise<void> {
  const session = await launch({ deviceScaleFactor: 2 });
  try {
    // Long enough to photograph the confirmation before it goes away.
    await session.worker.evaluate(() => chrome.storage.local.set({ dismissAfterMs: 600_000 }));
    session.api.addCollection("Reading group");
    session.api.addCollection("Commonplace");
    session.api.addCollection("Work");
    const url = "https://field-notes.example/essays/keeping-what-you-read";
    await serve(session.context, url, ARTICLE);

    // 640 by 400 at twice the density: the store's 1280 by 800, with the interface legible.
    const shot = async (page: Page, name: string) => {
      await page.waitForTimeout(400);
      await writeFile(join(here, name), await page.screenshot());
    };
    const open = async () => {
      const page = await session.context.newPage();
      await page.setViewportSize({ width: 640, height: 400 });
      await page.goto(url);
      return page;
    };

    const page = await open();
    await clickSave(session, page);
    const card = page.locator("library-extension-ui").locator(".confirmation");
    await card.waitFor();
    await card.locator("button.chip", { hasText: "Commonplace" }).click();
    await card.locator("textarea").fill("For the essay on note-taking habits.");
    await shot(page, "screenshot-1-save.png");
    await page.close();

    const second = await open();
    // Selected as a reader does, with the pointer, so the button stands where the pointer let go.
    const ends = await second.evaluate(() => {
      const paragraph = document.querySelectorAll("article p")[1] as HTMLElement;
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      const lines = Array.from(range.getClientRects());
      const first = lines[0] as DOMRect;
      const last = lines[lines.length - 1] as DOMRect;
      return {
        from: { x: first.left + 1, y: (first.top + first.bottom) / 2 },
        to: { x: last.right + 6, y: (last.top + last.bottom) / 2 },
      };
    });
    await second.mouse.move(ends.from.x, ends.from.y);
    await second.mouse.down();
    await second.mouse.move(ends.to.x, ends.to.y, { steps: 8 });
    await second.mouse.up();
    const button = second.locator("library-extension-ui").locator("button.highlight");
    await button.waitFor();
    await shot(second, "screenshot-2-highlight.png");
    await button.click();
    await second.waitForFunction(() => (CSS.highlights.get("library-highlight")?.size ?? 0) > 0);
    await second.evaluate(() => document.getSelection()?.removeAllRanges());
    if ((await drawnHighlights(second)).length === 0) throw new Error("No highlight was drawn");
    await second.close();

    // Highlights made anywhere show on the page when it is opened again.
    const third = await open();
    await third.waitForFunction(() => (CSS.highlights.get("library-highlight")?.size ?? 0) > 0);
    await shot(third, "screenshot-3-highlights-return.png");
    await third.close();
  } finally {
    await session.close();
  }
}

async function images(): Promise<void> {
  const browser = await chromium.launch(
    process.env.PLAYWRIGHT_CHROMIUM_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
      : {},
  );
  const page = await browser.newPage({ deviceScaleFactor: 1 });

  // The store icon: 96 pixels of artwork centred in 128, as the store's image guidelines ask.
  await page.setViewportSize({ width: 128, height: 128 });
  await page.setContent(
    `<body style="margin:0;background:transparent"><img src="${MARK()}" width="96" height="96" style="display:block;margin:16px"></body>`,
  );
  await page.locator("img").evaluate((img: HTMLImageElement) => img.decode());
  await writeFile(join(here, "icon-128.png"), await page.screenshot({ omitBackground: true }));

  // The small promo tile, 440 by 280: the mark and the wordmark on paper, no other text.
  await page.setViewportSize({ width: 440, height: 280 });
  await page.setContent(`<body style="margin:0">
    <div style="width:440px;height:280px;box-sizing:border-box;background:${PAPER};display:flex;align-items:center;justify-content:center;gap:22px;border:10px solid ${PLATE};">
      <img src="${MARK()}" width="112" height="112" style="filter:drop-shadow(4px 4px 0 ${INK})">
      <img src="${WORDMARK}" alt="ink &amp; wit" width="210">
    </div></body>`);
  for (const img of await page.locator("img").all())
    await img.evaluate((el: HTMLImageElement) => el.decode());
  await writeFile(join(here, "promo-small-440x280.png"), await page.screenshot());
  await browser.close();
}

await images();
await screenshots();
console.log(`Wrote the store images to ${here}`);
