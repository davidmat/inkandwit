// @vitest-environment node
/**
 * Diagrams drawn from their source in the built app (docs/mixed-media.md, step 4; decision 1060):
 * what is loaded and when, and that drawing one asks no other site for anything.
 */
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { onlyForDiagrams } from "../sw-plugin.ts";
import { type BuiltApp, cached, openControlled, startBuiltApp } from "./built-app";

vi.setConfig({ testTimeout: 90_000 });

/** In every drawing Mermaid makes, so in its code and in nothing of the app's. */
const MARK = "data-mermaid-version";

let app: BuiltApp;

beforeAll(async () => {
  app = await startBuiltApp({ main: {} });
}, 180_000);

afterAll(async () => {
  await app?.close();
});

/** Opens a page, and gives what it asked for: every address, and the scripts that hold Mermaid. */
async function open(path: string, ready: (page: Page) => Promise<unknown>) {
  app.signIn("u1");
  // Without the service worker, so every script is asked of the server where the test sees it.
  const context = await app.browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const asked: string[] = [];
  const mermaid: string[] = [];
  page.on("request", (request) => {
    if (/^https?:/.test(request.url())) asked.push(request.url());
  });
  page.on("response", async (response) => {
    if (!response.url().endsWith(".js")) return;
    if ((await response.text().catch(() => "")).includes(MARK)) mermaid.push(response.url());
  });
  await page.goto(`${app.origin}${path}`);
  await ready(page);
  await page.waitForLoadState("networkidle");
  return { page, asked, mermaid, close: () => context.close() };
}

describe("diagrams in the built app", () => {
  it("load the drawing library only on a page that holds a diagram", async () => {
    const without = await open("/items/a1", (page) => page.locator(".reader-code").waitFor());
    expect(without.mermaid).toEqual([]);
    await without.close();
    const drawn = await open("/items/mm2", async (page) => {
      await page.locator("figure[data-diagram]").first().scrollIntoViewIfNeeded();
      await page.locator(".reader-diagram img").waitFor();
    });
    expect(drawn.mermaid.length).toBeGreaterThan(0);
    await drawn.close();
  });

  it("stand on the page's own ground by night, while a kept drawing keeps its white (#901)", async () => {
    const { page, close } = await open("/items/mm2", async (page) => {
      await page.emulateMedia({ colorScheme: "dark" });
      await page.locator(".reader-diagram img").waitFor();
    });
    const look = () =>
      page.evaluate(() => {
        const diagram = document.querySelector(".reader-diagram img") as HTMLImageElement;
        const drawing = document.querySelector(".reader-drawing img") as HTMLImageElement;
        return {
          ground: getComputedStyle(diagram).backgroundColor,
          drawing: getComputedStyle(drawing).backgroundColor,
          source: diagram.src,
          words: getComputedStyle(document.querySelector(".reader p") as Element).color,
        };
      });
    // Drawn again for the theme it is now: its words are in the text's own colour.
    const hex = (rgb: string) =>
      `#${(rgb.match(/\d+/g) ?? [])
        .slice(0, 3)
        .map((part) => Number(part).toString(16).padStart(2, "0"))
        .join("")}`;
    await expect
      .poll(async () => {
        const { source, words } = await look();
        const svg = decodeURIComponent(source).toLowerCase();
        return (
          svg.includes(hex(words)) || svg.includes(words.replaceAll(" ", "")) || svg.includes(words)
        );
      })
      .toBe(true);
    const night = await look();
    expect(night.ground).toBe("rgba(0, 0, 0, 0)");
    expect(night.drawing).toBe("rgb(255, 255, 255)");
    await page.emulateMedia({ colorScheme: "light" });
    await expect.poll(async () => (await look()).source).not.toBe(night.source);
    await close();
  });

  it("draw, show their source, and stay code when they cannot be drawn", async () => {
    const { page, close } = await open("/items/mm2", (page) =>
      page.locator(".reader-diagram img").waitFor(),
    );
    const picture = page.locator(".reader-diagram img");
    await expect
      .poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
      .toBe(true);
    const source = page.getByRole("button", { name: "Source" });
    // The second diagram's source is broken: it has no drawing, and so no button.
    await page.locator("figure[data-diagram]").nth(1).scrollIntoViewIfNeeded();
    expect(await source.count()).toBe(1);
    expect(await page.locator("figure[data-diagram]").nth(1).locator("pre").isVisible()).toBe(true);
    await source.focus();
    await page.keyboard.press("Enter");
    expect(await picture.isVisible()).toBe(false);
    expect(await page.getByText("colours{Two colours?}").isVisible()).toBe(true);
    await page.keyboard.press("Enter");
    expect(await picture.isVisible()).toBe(true);
    await close();
  });

  it("ask no other site for anything, whatever their source names", async () => {
    app.answer = (_method, path) =>
      path === "/items/mm2/content"
        ? {
            status: 200,
            body: {
              itemId: "mm2",
              blocks: [
                {
                  type: "code",
                  language: "mermaid",
                  text: [
                    '%%{init: {"securityLevel": "loose", "themeCSS": "@import url(https://evil.example/a.css);"}}%%',
                    "flowchart LR",
                    '  A@{ img: "https://evil.example/p.png", label: "A picture", w: 60, h: 60 }',
                    `  A --> B["<img src='https://evil.example/q.png'>"]`,
                  ].join("\n"),
                },
              ],
              extractor: { name: "defuddle", version: "1" },
              quality: 1,
            },
          }
        : undefined;
    try {
      const { asked, close } = await open("/items/mm2", async (page) => {
        const picture = page.locator(".reader-diagram img");
        await picture.waitFor();
        // The drawing does name the address: it is the picture that never asks for it.
        expect(decodeURIComponent((await picture.getAttribute("src")) ?? "")).toContain(
          'href="https://evil.example/p.png"',
        );
        await page.waitForTimeout(500);
      });
      expect(asked.filter((url) => !/^http:\/\/(?:localhost|127\.0\.0\.1):/.test(url))).toEqual([]);
      await close();
    } finally {
      app.answer = undefined;
    }
  });

  it("are not kept on the device before one is read", async () => {
    app.signIn("u1");
    const { context, page } = await openControlled(app);
    const files = Object.values(await cached(page))
      .flat()
      .filter((url) => url.startsWith(app.origin) && url.endsWith(".js"));
    expect(files.length).toBeGreaterThan(0);
    const texts = await page.evaluate(
      (urls) => Promise.all(urls.map((url) => fetch(url).then((r) => r.text()))),
      files,
    );
    expect(files.filter((_, i) => texts[i]?.includes(MARK))).toEqual([]);
    await context.close();
    expect(onlyForDiagrams(["/a/node_modules/@mermaid-js/core/dist/x.js"])).toBe(true);
    expect(onlyForDiagrams(["/a/node_modules/mermaid/x.js", "/a/src/ItemPage.tsx"])).toBe(false);
    expect(onlyForDiagrams([])).toBe(false);
  });
});
