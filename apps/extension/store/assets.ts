/**
 * Draws the Chrome Web Store listing's images into store/ (decision 503): the store icon, four
 * screenshots of the extension at work, each under one line that says what it shows, and the small
 * promo tile. The screenshots run the built extension in headless Chromium against the tests'
 * stand-in API, so they show the extension as it is. Run with `pnpm --filter @library/extension store-assets` and commit the
 * files; set PLAYWRIGHT_CHROMIUM_PATH if Playwright's Chromium is missing.
 */

import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright";
import { markSvg } from "../../../scripts/icons.ts";
import { clickSave, launch, serve } from "../test/browser.ts";

const here = dirname(fileURLToPath(import.meta.url));

/** Riso tokens (docs/design/riso-tokens.json). */
const PAPER = "#fafafa";
const PLATE = "#2f5ae0";

/** The drawn "ink & wit" wordmark (docs/brand.md, decision 581). */
const WORDMARK = `data:image/svg+xml;base64,${readFileSync(join(here, "../../../docs/design/wordmark.svg")).toString("base64")}`;

const MARK = `data:image/svg+xml;base64,${Buffer.from(markSvg({ rounded: true, small: false, scale: 1 })).toString("base64")}`;

/** An essay written for these pictures; no real site is shown. */
const article = (figure = "") => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Keeping what you read</title>
<style>
  body { margin: 0; background: #ffffff; color: #1f1f1f; font: 17px/1.6 Georgia, "Times New Roman", serif; }
  header { border-bottom: 1px solid #e2e2e2; padding: 10px 28px; font: 600 13px system-ui, sans-serif; color: #6b6b6b; letter-spacing: .04em; text-transform: uppercase; }
  article { max-width: 540px; margin: 0 auto; padding: 22px 24px 60px; }
  h1 { font-size: 30px; line-height: 1.15; margin: 0 0 6px; }
  .byline { font: 13px system-ui, sans-serif; color: #6b6b6b; margin-bottom: 18px; }
  p { margin: 0 0 14px; }
  img { display: block; width: 250px; margin: 0 0 14px; }
</style></head>
<body><header>Field Notes · Essays</header>
<main><article>
<h1>Keeping what you read</h1>
<div class="byline">An essay on commonplace books · 8 min read</div>
${figure}<p>For centuries readers kept commonplace books: a notebook of passages worth returning to, copied out by hand and arranged under headings of their own.</p>
<p>The habit was never about storage. Copying a passage out <em>slowed the reader down</em> long enough to decide why it mattered, and the headings turned scattered reading into something closer to a map.</p>
<p>A good library of saved pages can do the same work, if saving is quick enough to do in the moment and the passages you mark come back when they are useful again.</p>
<p>The test of a reading system is not how much it holds but how often it hands you the right page at the right time.</p>
</article></main></body></html>`;

/** A drawing for the picture of a capture, made here like the essay. */
const FIGURE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 250 170" font-family="system-ui, sans-serif" font-size="11">
<rect width="250" height="170" fill="#efefef"/>
${[38, 62, 55, 84, 97, 118]
  .map(
    (h, i) =>
      `<rect x="${24 + i * 35}" y="${142 - h}" width="24" height="${h}" fill="${i === 5 ? PLATE : "#a6a6a6"}"/>`,
  )
  .join("")}
<path d="M16 142h218" stroke="#141414"/><text x="16" y="158" fill="#141414">Pages read again, by month</text></svg>`;

/** The store's 1280 by 800, drawn at 640 by 400 and twice the density so the words are legible. */
const FRAME = { width: 640, height: 400 };
/** The page's part of a picture, under its line. */
const VIEW = { width: 584, height: 312 };

async function screenshots(): Promise<void> {
  const session = await launch({ deviceScaleFactor: 2 });
  try {
    for (const name of ["Reading group", "Commonplace", "Work"]) session.api.addCollection(name);
    const url = "https://field-notes.example/essays/keeping-what-you-read";
    const drawing = "https://field-notes.example/essays/read-again.svg";
    await serve(session.context, url, article());
    await serve(
      session.context,
      `${url}?figure`,
      article(`<img src="${drawing}" alt="Pages read again, by month">`),
    );
    await session.context.route(drawing, (route) =>
      route.fulfill({ contentType: "image/svg+xml", body: FIGURE }),
    );

    const open = async (address = url, view = VIEW) => {
      const page = await session.context.newPage();
      await page.setViewportSize(view);
      await page.goto(address);
      return page;
    };
    /** Puts a page's picture in a frame under one line that says what it shows. */
    const frame = await open("about:blank", FRAME);
    const shot = async (page: Page, line: string, name: string) => {
      await page.waitForTimeout(400);
      const picture = (await page.screenshot()).toString("base64");
      await frame.bringToFront();
      await frame.setContent(`<body style="margin:0;background:${PAPER};color:#141414">
        <p style="margin:0;height:62px;display:flex;align-items:center;padding:0 28px;font:700 21px 'Bricolage Grotesque',system-ui,sans-serif">${line}</p>
        <img alt="" src="data:image/png;base64,${picture}" style="display:block;box-sizing:content-box;width:${VIEW.width}px;height:${VIEW.height}px;margin-left:26px;border:2px solid #141414;border-radius:12px;box-shadow:3px 3px 0 #141414"></body>`);
      await frame.locator("img").evaluate((img: HTMLImageElement) => img.decode());
      await writeFile(join(here, name), await frame.screenshot());
      await page.close();
    };

    const page = await open();
    await clickSave(session, page);
    const card = page.locator("library-extension-ui").locator(".confirmation");
    await card.locator(".collections").waitFor();
    await card.locator("button.chip", { hasText: "Commonplace" }).click();
    await card.locator("textarea").fill("For the essay on note-taking habits.");
    // The pointer stays on the card, which keeps it there, and the note is saved as it is left.
    await card.locator("textarea").blur();
    await card.locator(".status", { hasText: "Note saved." }).waitFor();
    await shot(page, "Save the page you are on, in one click", "screenshot-1-save.png");

    const second = await open();
    // Selected as a reader does, with the pointer, so the button stands where the pointer let go.
    const ends = await second.evaluate(() => {
      const paragraph = document.querySelectorAll("article p")[1] as HTMLElement;
      paragraph.scrollIntoView({ block: "center" });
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
    await second.locator("library-extension-ui").locator("button.highlight").waitFor();
    await shot(second, "Highlight a passage where you read it", "screenshot-2-highlight.png");

    const third = await open(`${url}?figure`);
    await session.worker.evaluate(
      async ({ url, src }) => {
        const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === url);
        const { library } = globalThis as unknown as { library: Record<string, CallableFunction> };
        await library.captureImage?.(tab, src);
      },
      { url: third.url(), src: drawing },
    );
    await third.locator("library-extension-ui").locator(".message").waitFor();
    await shot(third, "Capture an image with a right-click", "screenshot-3-capture.png");

    // Twice the room at half the size, so that the page's first steps are in the picture.
    const connect = session.context.pages().find((open) => open.url().endsWith("/connect.html"));
    if (!connect) throw new Error("The connect page is not open");
    await connect.setViewportSize({ width: VIEW.width * 1.5, height: VIEW.height * 1.5 });
    await connect.bringToFront();
    await connect.evaluate(() => scrollTo(0, 0));
    await shot(connect, "Connect it once to your own library", "screenshot-4-connect.png");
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
    `<body style="margin:0;background:transparent"><img src="${MARK}" width="96" height="96" style="display:block;margin:16px"></body>`,
  );
  await page.locator("img").evaluate((img: HTMLImageElement) => img.decode());
  await writeFile(join(here, "icon-128.png"), await page.screenshot({ omitBackground: true }));

  // The small promo tile, 440 by 280: the wordmark alone on paper, whose ampersand is the mark.
  await page.setViewportSize({ width: 440, height: 280 });
  await page.setContent(`<body style="margin:0">
    <div style="width:440px;height:280px;box-sizing:border-box;background:${PAPER};display:flex;align-items:center;justify-content:center;border:10px solid ${PLATE};">
      <img src="${WORDMARK}" alt="ink &amp; wit" width="300">
    </div></body>`);
  for (const img of await page.locator("img").all())
    await img.evaluate((el: HTMLImageElement) => el.decode());
  await writeFile(join(here, "promo-small-440x280.png"), await page.screenshot());
  await browser.close();
}

await images();
await screenshots();
console.log(`Wrote the store images to ${here}`);
