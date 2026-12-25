/**
 * The page the app's reader draws with, in a browser: it draws the demo item, tells Swift what it
 * has to, and asks no other site for anything. The app's own tests draw it in WebKit on a Mac.
 */
import { readFile } from "node:fs/promises";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Drawn, Said } from "../reader/reader.ts";

const file = (path: string) => readFile(new URL(`../InkAndWit/${path}`, import.meta.url));
const TYPES: Record<string, string> = {
  html: "text/html",
  js: "text/javascript",
  css: "text/css",
  woff2: "font/woff2",
};

type Bridge = {
  inkAndWit: {
    draw(drawn: Drawn): void;
    show(highlights: Drawn["highlights"]): void;
    selected(): { quote: string; position: { start: number; end: number } } | null;
    reveal(id: string): boolean;
    note(words: string): void;
  };
  said: Said[];
};

let browser: Browser;
let page: Page;
let drawn: Drawn;
const elsewhere: string[] = [];

beforeAll(async () => {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH;
  browser = await chromium.launch(executablePath ? { executablePath } : {});
  page = await browser.newPage({ viewport: { width: 390, height: 700 } });
  await page.addInitScript(() => {
    const it = window as unknown as Bridge & { webkit: unknown };
    it.said = [];
    it.webkit = { messageHandlers: { reader: { postMessage: (m: Said) => it.said.push(m) } } };
  });
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== "app.test") {
      elsewhere.push(url.href);
      return route.abort();
    }
    const name = url.pathname.slice(1);
    // The app answers these from the API; here there is none.
    if (name.endsWith("/media")) return route.abort();
    const body = await file(`Reader/${name}`);
    return route.fulfill({ body, contentType: TYPES[name.split(".").pop() ?? ""] ?? "" });
  });
  await page.goto("https://app.test/index.html");
  const demo = JSON.parse((await file("Demo/demo.json")).toString());
  drawn = {
    title: "The bitter lesson, revisited",
    byline: "Ada · example.com",
    blocks: demo.answers["/items/*/content"].blocks,
    highlights: [{ id: "h1", position: { start: 51, end: 144 }, hasNote: true }],
    offset: null,
    size: "medium",
  };
  await page.evaluate((it) => (window as unknown as Bridge).inkAndWit.draw(it), drawn);
});

afterAll(() => browser?.close());

const said = () => page.evaluate(() => (window as unknown as Bridge).said);

it("says it is ready, and draws the title and the text", async () => {
  expect((await said())[0]).toEqual({ type: "ready" });
  expect(await page.locator("h1").allTextContents()).toEqual(["The bitter lesson, revisited"]);
  expect(await page.locator("#text").textContent()).toContain("general methods");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

it("tells of a highlight that is pressed, and takes new ones", async () => {
  await page.locator("mark").first().click();
  expect(await said()).toContainEqual({ type: "highlight", id: "h1" });
  await page.evaluate(() => (window as unknown as Bridge).inkAndWit.show([]));
  expect(await page.locator("mark").count()).toBe(0);
});

it("hands over what is selected, once", async () => {
  const [first, second] = await page.evaluate(() => {
    const paragraph = document.querySelector("#text p") as HTMLElement;
    document.getSelection()?.selectAllChildren(paragraph);
    const { inkAndWit } = window as unknown as Bridge;
    return [inkAndWit.selected(), inkAndWit.selected()];
  });
  expect(first?.quote.length).toBeGreaterThan(20);
  expect(first?.position.end).toBeGreaterThan(first?.position.start ?? 0);
  expect(second).toBeNull();
});

it("tells the place while the text scrolls, and once more when it rests", async () => {
  await page.evaluate(() => window.scrollTo(0, 400));
  await expect
    .poll(async () => (await said()).some((it) => it.type === "place" && it.settled))
    .toBe(true);
});

it("opens where the member stopped", async () => {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.evaluate((drawn) => (window as unknown as Bridge).inkAndWit.draw(drawn), {
    ...drawn,
    offset: 700,
  });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
});

it("draws an entry with what its feed attaches, and says why its page is not there", async () => {
  const demo = JSON.parse((await file("Demo/demo.json")).toString());
  const { blocks, enclosures } = demo.answers["/entries/en6/content?origin=auto"];
  await page.evaluate((it) => (window as unknown as Bridge).inkAndWit.draw(it), {
    ...drawn,
    title: "Episode 612",
    blocks,
    enclosures,
    highlights: [],
    entry: "https://changelog.example.org/podcast/612",
    note: "The full page could not be read.",
  });
  expect(await page.locator("#text > :first-child audio").count()).toBe(1);
  expect(await page.locator("#text a").allTextContents()).toEqual(["transcript.pdf"]);
  expect(await page.locator("#head .note").allTextContents()).toEqual([
    "The full page could not be read.",
  ]);
  await page.evaluate(() => (window as unknown as Bridge).inkAndWit.note(""));
  expect(await page.locator("#head .note").count()).toBe(0);
  await page.evaluate((it) => (window as unknown as Bridge).inkAndWit.draw(it), drawn);
});

it("asks for an old page's pictures over https, never in the clear", async () => {
  await page.evaluate(() => {
    const picture = new Image();
    picture.src = "http://pictures.test/old.png";
    document.getElementById("text")?.append(picture);
  });
  await expect.poll(() => elsewhere).toContain("https://pictures.test/old.png");
  expect(elsewhere.filter((url) => url.startsWith("http:"))).toEqual([]);
});

it("asks no other site for anything but the pictures of the text", () => {
  expect(elsewhere.filter((url) => !/\.(png|jpe?g|webp|svg|gif)(\?|$)/.test(url))).toEqual([]);
});

it("draws an Encyclopedia page with numbers that lead to its sources", async () => {
  const demo = JSON.parse((await file("Demo/demo.json")).toString());
  const { body, citations } = demo.answers["/pages/pg1"];
  const capture = {
    ...citations[1],
    id: "h9",
    capture: { kind: "image", at: null, hasMedia: true, description: "A log of undone steps" },
  };
  await page.evaluate((it) => (window as unknown as Bridge).inkAndWit.draw(it), {
    title: "Agent scaffolding",
    lede: "What is built around a model.",
    byline: "Concept · revision 3",
    highlights: [],
    offset: null,
    size: "medium",
    page: { body: `${body}\n\n[figure:h9]`, citations: [...citations, capture] },
  } satisfies Drawn);
  expect(await page.locator("#text h2").allTextContents()).toEqual(["What it is", "Will it last"]);
  expect(await page.locator("#head .lede").textContent()).toBe("What is built around a model.");
  expect(await page.locator(".cite").allTextContents()).toEqual(["1", "2", "3", "4", "5", "6"]);
  expect(await page.locator("figcaption").textContent()).toContain("A log of undone steps");
  // The picture is asked for at the API's own path, which this test does not serve.
  await expect.poll(() => page.locator("#text img").count()).toBe(0);
  await page.locator(".cite button").nth(2).click();
  expect(await said()).toContainEqual({ type: "cite", source: "highlight:h2" });

  // A passage over a number and into the next sentence is the words alone.
  const passage = await page.evaluate(() => {
    const line = document.querySelectorAll("#text p")[2] as HTMLElement;
    document.getSelection()?.selectAllChildren(line);
    return (window as unknown as Bridge).inkAndWit.selected();
  });
  expect(passage).toEqual({
    quote:
      "The revisit argues the scaffolding is the domain knowledge the essay warned about. You read this as the argument for keeping tools small and replaceable.",
    prefix: expect.stringMatching(/Will it last $/),
    suffix: expect.stringMatching(/^ One thread holds/),
  });
});
