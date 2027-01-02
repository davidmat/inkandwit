/**
 * Draws the social card, the picture a link to the site is shown with (docs/brand.md, "Social
 * card", decision 1962): the full lockup in its frame, and under the frame the one line that says
 * what Ink & Wit is, as the landing page's cover has them. It writes `public/og.png`, 1200 by 630.
 *
 * Nothing is written here twice: the lockup, the line, the faces and the colours are read from the
 * built landing page, so the card cannot say another sentence than the page does. Run
 * `pnpm --filter @library/site card` after the lockup, the line or the colours change, and commit
 * the picture (set `PLAYWRIGHT_CHROMIUM_PATH` if Playwright's own Chromium is missing).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const DIST = here("./dist/");

export const CARD = { width: 1200, height: 630 };

/** The one line, cut where its two halves meet, so the card sets one over the other. */
export function lineOf(html: string): string[] {
  const line = html.match(/<p class="entrance-what">([^<]+)<\/p>/)?.[1]?.trim();
  if (!line) throw new Error("The landing page has no line under its cover");
  return line.split(/(?<=\.) /);
}

/** What the card is made of, from the landing page as built. */
export function cardHtml(html: string): string {
  const stylesheet = html.match(/<link rel="stylesheet"[^>]* href="([^"]+)"/)?.[1];
  const lockup = html.match(/<div class="lockup">[\s\S]*?<\/div>/)?.[0];
  if (!stylesheet || !lockup) throw new Error("The landing page has no stylesheet or no lockup");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="color-scheme" content="light" />
    <link rel="stylesheet" href="${stylesheet}" />
    <style>
      html,
      body {
        height: ${CARD.height}px;
        width: ${CARD.width}px;
      }
      body {
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .card-sheet {
        align-items: center;
        border: 3px solid var(--ink-line);
        display: flex;
        flex: 1;
        justify-content: center;
        margin: 40px 40px 0;
      }
      .card-sheet .lockup {
        width: 100%;
      }
      .card-sheet .lockup-small {
        font-size: 17px;
      }
      .card-sheet .lockup-name {
        margin: 30px auto 30px;
        width: 660px;
      }
      .card-sheet .lockup-rule {
        border-top-width: 3px;
        margin-bottom: 22px;
        width: 350px;
      }
      .card-sheet .lockup-tagline {
        font-size: 54px;
        margin-bottom: 24px;
      }
      .card-sheet .lockup-tagline span {
        display: inline;
      }
      .card-line {
        color: var(--ink);
        font: 600 31px / 1.26 var(--font-display);
        letter-spacing: -0.005em;
        margin: 0;
        padding: 25px 0 29px;
        text-align: center;
      }
      .card-line span {
        display: block;
      }
    </style>
  </head>
  <body>
    <div class="card-sheet">${lockup}</div>
    <p class="card-line">${lineOf(html)
      .map((half) => `<span>${half}</span>`)
      .join("")}</p>
  </body>
</html>
`;
}

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
};

async function draw(): Promise<void> {
  if (!existsSync(join(DIST, "index.html"))) throw new Error("Build the site first: vite build");
  const card = cardHtml(readFileSync(join(DIST, "index.html"), "utf8"));
  // The stylesheet names its faces by address, so the card is served from the built site.
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    const file = join(DIST, path);
    if (path === "/card") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(card);
    } else if (existsSync(file) && TYPES[extname(file)]) {
      res.writeHead(200, { "content-type": TYPES[extname(file)] });
      res.end(readFileSync(file));
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH;
  const browser = await chromium.launch(executablePath ? { executablePath } : {});
  try {
    const page = await browser.newPage({
      viewport: CARD,
      deviceScaleFactor: 1,
      colorScheme: "light",
      // The cover prints itself as it loads: the card is the sheet once it is dry.
      reducedMotion: "reduce",
    });
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/card`);
    await page.evaluate(() => document.fonts.ready);
    for (const face of ["800 16px Bricolage Grotesque Variable", "italic 16px Spectral"])
      if (!(await page.evaluate((f) => document.fonts.check(f), face)))
        throw new Error(`The card would be drawn without its face: ${face}`);
    writeFileSync(here("./public/og.png"), await page.screenshot({ type: "png" }));
  } finally {
    await browser.close();
    server.close();
  }
}

if (process.argv[1] === here("./card.ts")) await draw();
