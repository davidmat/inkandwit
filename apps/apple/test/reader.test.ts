/**
 * The page the app's reader draws with, in a browser: it draws the demo item, tells Swift what it
 * has to, and asks no other site for anything. The app's own tests draw it in WebKit on a Mac.
 */
import { readFile } from "node:fs/promises";
import type { Block } from "@library/schema";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Drawn, Said } from "../reader/reader.ts";
import type { Passage } from "../reader/spoken.ts";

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
    open(content: string, head: string, layout: string): void;
    show(highlights: Drawn["highlights"]): void;
    selected(): { quote: string; position: { start: number; end: number } } | null;
    reveal(id: string): boolean;
    note(words: string, url?: string): void;
    goBack(): void;
    look(step: number, face: string, lines: number): void;
    blockAt(x: number, y: number): { x: number; y: number; w: number; h: number } | null;
    region(on: boolean): void;
    play(id: string, at: number, src: string | null): boolean;
    foot(name: string | null): void;
    heading(index: number): void;
    said(second: number | null): void;
    passages(): { passages: Passage[]; at: number };
    reading(passage: { start: number; end: number } | null): void;
  };
  said: Said[];
};

let browser: Browser;
let page: Page;
let drawn: Drawn;
const elsewhere: string[] = [];
const pdfPages: string[] = [];
/** The pictures of other sites that were asked of the app. */
const kept: string[] = [];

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
    // The one that is pressed: a figure whose picture does not come is taken out of the page.
    if (name === "highlights/shown/media") {
      return route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"/>',
      });
    }
    // A picture of another site, which the app keeps: here it has those that are named "kept".
    if (name === "picture") {
      kept.push(url.searchParams.get("src") ?? "");
      if (!kept.at(-1)?.includes("kept")) return route.abort();
      return route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"/>',
      });
    }
    // The app answers these from the API; here there is none.
    if (name.endsWith("/media")) return route.abort();
    // A page of a PDF, which the system draws: here a red one.
    if (name.startsWith("pdf/")) {
      pdfPages.push(url.pathname + url.search);
      return route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="780" height="1009"><rect width="780" height="1009" fill="red"/></svg>',
      });
    }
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
  };
  await page.evaluate((it) => (window as unknown as Bridge).inkAndWit.draw(it), drawn);
});

afterAll(() => browser?.close());

/** The demo item drawn again from its top. */
async function fresh(): Promise<void> {
  await page.evaluate((it) => (window as unknown as Bridge).inkAndWit.draw(it), drawn);
  await page.evaluate(() => window.scrollTo(0, 0));
}

const said = () => page.evaluate(() => (window as unknown as Bridge).said);

it("says it is ready, and draws the title and the text", async () => {
  expect((await said())[0]).toEqual({ type: "ready" });
  expect(await page.locator("#head h1").allTextContents()).toEqual([
    "The bitter lesson, revisited",
  ]);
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

it("draws the text of an entry from the API's whole answer, whatever became of its page", async () => {
  const demo = JSON.parse((await file("Demo/demo.json")).toString());
  const answers = Object.entries<{ page: string; blocks: unknown[] }>(demo.answers).filter(
    ([path]) => /^\/entries\/.+\/content/.test(path),
  );
  expect(answers.map(([, { page }]) => page)).toContain("failed");
  for (const [path, answer] of answers) {
    await page.evaluate(
      ([content, head]) => (window as unknown as Bridge).inkAndWit.open(content, head, "null"),
      [
        JSON.stringify(answer),
        JSON.stringify({
          title: path,
          byline: "",
          highlights: [],
          entry: "https://a.test/",
        }),
      ] as const,
    );
    expect(await page.locator("#text > *").count(), path).toBeGreaterThan(0);
  }
  await page.evaluate((it) => (window as unknown as Bridge).inkAndWit.draw(it), drawn);
});

it("shows a picture the feed attaches above a text that has none, and never as a file", async () => {
  const picture = { url: "https://pictures.test/lead.jpg", type: null, length: null };
  const images = async (blocks: Block[]) => {
    await page.evaluate((it) => (window as unknown as Bridge).inkAndWit.draw(it), {
      ...drawn,
      blocks,
      enclosures: [picture],
      highlights: [],
      entry: "https://a.test/",
    });
    expect(await page.locator("#text a").count()).toBe(0);
    return page
      .locator("#text img")
      .evaluateAll((all) => all.map((it) => (it as HTMLElement).dataset.source));
  };
  const words = { type: "paragraph" as const, content: [{ text: "An excerpt." }] };
  expect(await images([words])).toEqual([picture.url]);
  const own = { type: "image" as const, src: "https://pictures.test/own.jpg", alt: "" };
  expect(await images([words, own])).toEqual([own.src]);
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

const draw = (over: Partial<Drawn>) =>
  page.evaluate(
    (it) => {
      const bridge = window as unknown as Bridge;
      bridge.said.length = 0;
      window.scrollTo(0, 0);
      bridge.inkAndWit.draw(it);
    },
    { ...drawn, highlights: [], ...over },
  );
const about = { type: "article" as const, url: "https://example.com/a", places: [] };

it("says what a text lacks of its file, in the API's words (decision 1884)", async () => {
  const missing = "One chapter of this book could not be read and was left out.";
  const content = JSON.stringify({ blocks: drawn.blocks, missing });
  await page.evaluate(
    ([content, head]) =>
      (window as unknown as Bridge).inkAndWit.open(content as string, head as string, "null"),
    [content, JSON.stringify({ title: "A book", byline: "", highlights: [], offset: null })],
  );
  expect(await page.locator("#head .note").allTextContents()).toEqual([missing]);
});

it("draws a PDF's pages with its words over them, and captures a region of one", async () => {
  const demo = JSON.parse((await file("Demo/demo.json")).toString());
  const { blocks } = demo.answers["/items/p1/content"];
  const layout = demo.answers["/items/p1/layout"];
  const mark = demo.answers["/sync"].highlights.find((it: { id: string }) => it.id === "hp1");
  await draw({ blocks, layout, highlights: [mark], item: { ...about, type: "pdf" } });
  await expect
    .poll(() => page.locator(".pdf-page canvas").first().getAttribute("width"))
    .toBe("780");
  expect(pdfPages).toContain("/pdf/0?w=390");
  expect(await page.locator(".pdf-page").count()).toBe(2);
  // One that was made on words alone is drawn where the pages have them.
  const box = page.locator(".pdf-highlight").first();
  await box.click({ force: true });
  expect(await said()).toContainEqual({ type: "highlight", id: "hp1" });

  await page.evaluate(() => (window as unknown as Bridge).inkAndWit.region(true));
  const at = await page.locator(".pdf-page").first().boundingBox();
  if (!at) throw new Error("no page");
  await page.mouse.move(at.x + 40, at.y + 100);
  await page.mouse.down();
  await page.mouse.move(at.x + 240, at.y + 200, { steps: 4 });
  await page.mouse.up();
  const region = (await said()).find((it) => it.type === "region");
  expect(region).toMatchObject({ rect: { page: 0 } });
  expect(region?.type === "region" && region.image?.length).toBeGreaterThan(100);

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect
    .poll(async () => (await said()).findLast((it) => it.type === "place" && it.settled))
    .toMatchObject({ page: expect.any(Number) });
});

it("hands a video of YouTube, a line of a transcript and a picture to Swift", async () => {
  const src = "https://www.youtube.com/watch?v=aqz-KE-bpKQ";
  const picture = "https://app.test/index.html?picture.png";
  await draw({
    item: { ...about, places: [{ src, at: 65 }] },
    blocks: [
      { type: "video", src, poster: picture },
      { type: "paragraph", content: [{ text: "Said here." }], time: { start: 12, end: 20 } },
      { type: "image", src: picture, alt: "A press" },
    ],
  });
  await page.locator(".reader-play").first().click();
  expect(await page.locator("iframe").count()).toBe(0);
  await page.locator("p[data-start]").click();
  await page.locator(".reader-image img").last().dispatchEvent("click");
  const all = await said();
  expect(all).toContainEqual({ type: "video", src, id: "aqz-KE-bpKQ", at: 65 });
  expect(all).toContainEqual({ type: "time", seconds: 12 });
  expect(all).toContainEqual({ type: "image", src: picture, alt: "A press" });
  // From a capture of a moment in it.
  expect(
    await page.evaluate((src) => (window as unknown as Bridge).inkAndWit.play("h", 30, src), src),
  ).toBe(true);
  expect(await said()).toContainEqual({ type: "video", src, id: "aqz-KE-bpKQ", at: 30 });
});

it("brings a heading of an Encyclopedia page to the top", async () => {
  const demo = JSON.parse((await file("Demo/demo.json")).toString());
  const { title, body, citations } = demo.answers["/pages/pg2"];
  await page.emulateMedia({ reducedMotion: "reduce" });
  await draw({ title, page: { body, citations } });
  const heading = page.locator("#text h2").nth(1);
  await page.evaluate(() => (window as unknown as Bridge).inkAndWit.heading(1));
  expect(await heading.evaluate((it) => it.getBoundingClientRect().top)).toBeCloseTo(16, 0);
  expect(await heading.evaluate((it) => it === document.activeElement)).toBe(true);
  // One that is not there leaves the page where it is.
  await page.evaluate(() => (window as unknown as Bridge).inkAndWit.heading(99));
  expect(await heading.evaluate((it) => it.getBoundingClientRect().top)).toBeCloseTo(16, 0);
  await page.emulateMedia({ reducedMotion: null });
});

it("hands a picture of an entry and a figure of an Encyclopedia page to Swift", async () => {
  const src = "https://app.test/index.html?figure.png";
  await draw({ entry: "https://a.test/", blocks: [{ type: "image", src, alt: "A chart" }] });
  await page.locator(".reader-image img").dispatchEvent("click");
  expect(await said()).toContainEqual({ type: "image", src, alt: "A chart" });

  const source = { type: "highlight", id: "shown", itemId: "a1", title: "A", quote: null };
  const capture = { kind: "image", description: "Two curves", hasMedia: true, at: null };
  await draw({
    blocks: [],
    page: { body: "[figure:shown]", citations: [{ ...source, capture } as never] },
  });
  await page.locator("#text figure img").dispatchEvent("click");
  expect(await said()).toContainEqual({
    type: "image",
    src: "/highlights/shown/media",
    alt: "Two curves",
  });
});

it("follows the phone's text size, a step of the member's and a typeface", async () => {
  await fresh();
  const read = () =>
    page.evaluate(() => {
      const { fontSize, fontFamily } = getComputedStyle(
        document.querySelector("#text p") as Element,
      );
      return { size: Number.parseFloat(fontSize), face: fontFamily };
    });
  const look = (step: number, face: string) =>
    page.evaluate(([step, face]) => (window as unknown as Bridge).inkAndWit.look(step, face, 1), [
      step,
      face,
    ] as const);
  await look(1, "newYork");
  const usual = await read();
  expect(usual.face).toMatch(/^ui-serif/);
  await look(1.5, "sanFrancisco");
  const large = await read();
  expect(large.size / usual.size).toBeCloseTo(1.5, 1);
  expect(large.face).toMatch(/^system-ui/);
  // Size and typeface change the text, never the width of the page.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // What the phone is set to is the size everything counts from.
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "32px";
  });
  expect((await read()).size).toBeCloseTo(32 * 1.1 * 1.5, 0);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "";
  });
  await look(1, "newYork");
});

it("tells when the title scrolls out of sight and comes back", async () => {
  await fresh();
  const titles = async () => (await said()).filter((it) => it.type === "title");
  await page.evaluate(() => window.scrollTo(0, 400));
  await expect.poll(async () => (await titles()).at(-1)).toEqual({ type: "title", isAway: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(async () => (await titles()).at(-1)).toEqual({ type: "title", isAway: false });
});

it("offers the page that could not be read under the reason", async () => {
  await fresh();
  await page.evaluate(() =>
    (window as unknown as Bridge).inkAndWit.note(
      "The page answered 403.",
      "https://news.example/a",
    ),
  );
  await page.getByRole("link", { name: "Open the page" }).click();
  expect(await said()).toContainEqual({ type: "link", url: "https://news.example/a" });
});

it("names the text that comes next, and says when it is pressed", async () => {
  await fresh();
  const foot = (name: string | null) =>
    page.evaluate((name) => (window as unknown as Bridge).inkAndWit.foot(name), name);
  await foot("Designing calm technology");
  await page.getByRole("button", { name: "Next: Designing calm technology" }).click();
  expect(await said()).toContainEqual({ type: "next" });
  await foot(null);
  expect(await page.locator("#foot button").count()).toBe(0);
});

it("heads a post with who wrote it, and says its first line once", async () => {
  const line = "Every agent needs an undo button.";
  await draw({
    title: `Ada Lovelace on X: "${line}"`,
    byline: "Ada Lovelace (@ada) · x.com · Mar 3, 2025",
    item: { ...about, type: "tweet" },
    blocks: [
      { type: "heading", level: 1, content: [{ text: `Ada Lovelace on X: "${line}"` }] },
      { type: "paragraph", content: [{ text: line }] },
    ],
  });
  expect(await page.locator("#head h1").textContent()).toBe("Ada Lovelace");
  expect(await page.locator("#head p").first().textContent()).toBe("@ada · x.com · Mar 3, 2025");
  expect(await page.getByText(line).filter({ visible: true }).count()).toBe(1);
  // An Article on X has a title of its own.
  await draw({ title: "On engines", byline: "Ada", item: { ...about, type: "tweet" } });
  expect(await page.locator("#head h1").textContent()).toBe("On engines");
});

it("says how long a text takes, and nothing of a short one", async () => {
  const text = (words: number) => [
    { type: "paragraph" as const, content: [{ text: "word ".repeat(words) }] },
  ];
  await draw({ byline: "Ada", blocks: text(1150) });
  expect(await page.locator("#head p").first().textContent()).toBe("Ada · 5 min");
  await draw({ byline: "Ada", blocks: text(200) });
  expect(await page.locator("#head p").first().textContent()).toBe("Ada");
});

it("marks the line that is being said, and keeps up with it", async () => {
  const blocks: Block[] = Array.from({ length: 30 }, (_, at) => ({
    type: "paragraph",
    content: [{ text: `Line ${at}. ${"It goes on for a while. ".repeat(6)}` }],
    time: { start: at * 10, end: at * 10 + 9 },
  }));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await draw({ blocks, item: { ...about, type: "audio" } });
  const at = (second: number | null) =>
    page.evaluate((second) => {
      (window as unknown as Bridge).inkAndWit.said(second);
      return [
        [...document.querySelectorAll(".said")].map((it) => it.textContent?.split(".")[0]),
        window.scrollY,
      ];
    }, second);
  expect(await at(5)).toEqual([["Line 0"], 0]);
  let scrolled = 0;
  for (let second = 15; second < 120; second += 10) scrolled = (await at(second))[1] as number;
  expect(scrolled).toBeGreaterThan(300);
  // Who scrolled away is not pulled back.
  await page.evaluate(() => window.scrollTo(0, 0));
  expect(await at(125)).toEqual([["Line 12"], 0]);
  expect(await at(null)).toEqual([[], 0]);
  await page.emulateMedia({ reducedMotion: null });
});

it("stays where it was opened while the pictures above it arrive", async () => {
  const late: (() => void)[] = [];
  await page.route("https://app.test/late*", async (route) => {
    await new Promise<void>((go) => late.push(go));
    await route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600"/>',
    });
  });
  const line = (at: number): Block => ({
    type: "paragraph",
    content: [{ text: `Line ${at}. ${"It goes on for a while. ".repeat(12)}` }],
  });
  const blocks: Block[] = Array.from({ length: 24 }, (_, at) =>
    at % 6 === 1 ? { type: "image", src: `https://app.test/late${at}.png`, alt: "" } : line(at),
  );
  await draw({ blocks, offset: 2200, item: about });
  const top = () =>
    page.evaluate(() => {
      const first = [...document.querySelectorAll("#text p")].find(
        (it) => it.getBoundingClientRect().bottom > 1,
      );
      return first?.textContent?.split(".")[0];
    });
  const before = await top();
  expect(before).not.toBe("Line 0");
  await expect.poll(() => late.length).toBeGreaterThan(1);
  for (const go of late) go();
  await expect
    .poll(() =>
      page.evaluate(() => [...document.images].filter((it) => it.naturalHeight === 600).length),
    )
    .toBeGreaterThan(1);
  await expect.poll(top).toBe(before);
});

it("hands the code of a listing to Swift, which has the clipboard", async () => {
  await draw({ blocks: [{ type: "code", text: "git init", language: null }], item: about });
  await page.getByRole("button", { name: "Copy code" }).click();
  expect(await said()).toContainEqual({ type: "copy", text: "git init" });
  await expect.poll(() => page.locator(".reader-copy").textContent()).toBe("Copied");
});

it("says what a voice reads from the place on the screen, and marks the paragraph", async () => {
  await fresh();
  const top = await page.evaluate(() => (window as unknown as Bridge).inkAndWit.passages());
  expect(top.at).toBe(0);
  expect(top.passages.length).toBeGreaterThan(3);
  const last = top.passages.at(-1) as Passage;
  const mark = (passage: Passage | null) =>
    page.evaluate((it) => (window as unknown as Bridge).inkAndWit.reading(it), passage);
  await mark(last);
  expect(await page.locator("#text .said").count()).toBe(1);
  expect(await page.locator("#text .said").textContent()).toContain(last.words.slice(0, 20));
  await mark(null);
  expect(await page.locator("#text .said").count()).toBe(0);
  // Opened at a place, it begins with that paragraph, wherever the screen could scroll to.
  const offset = last.start;
  await page.evaluate((it) => (window as unknown as Bridge).inkAndWit.draw(it), {
    ...drawn,
    offset,
  });
  const there = await page.evaluate(() => (window as unknown as Bridge).inkAndWit.passages());
  expect(there.at).toBe(offset);
});

it("says the text and its title are in the item's language, and breaks its long words", async () => {
  const blocks: Block[] = [
    {
      type: "paragraph",
      content: [
        { text: "Die Donaudampfschifffahrtsgesellschaft beschäftigte Kapitäne. ".repeat(6) },
      ],
    },
  ];
  const look = () =>
    page.evaluate(() => {
      const text = document.querySelector("#text") as HTMLElement;
      return [
        text.getAttribute("lang"),
        document.querySelector("#head h1")?.getAttribute("lang"),
        document.querySelector("#head p")?.getAttribute("lang"),
        getComputedStyle(text).hyphens,
      ];
    });
  await draw({ blocks, item: { ...about, language: "nl" } });
  expect(await look()).toEqual(["nl", "nl", null, "auto"]);
  await draw({ blocks, item: { ...about, language: "en_GB" } });
  expect((await look())[0]).toBe("en-GB");
  // Without one it reads as before, in the page's own.
  for (const language of [null, "", "no language"]) {
    await draw({ blocks, item: { ...about, language } });
    expect(await look()).toEqual([null, null, null, "manual"]);
  }
});

it("asks the app for the pictures of other sites, and the site itself where the app has none", async () => {
  const src = (name: string) => `http://pictures.example/a b/${name}.png?w=1&h=2+3`;
  const before = elsewhere.length;
  await draw({
    blocks: [
      { type: "image", src: src("kept"), alt: "One" },
      { type: "image", src: src("gone"), alt: "Two" },
      { type: "image", src: "/highlights/x/media", alt: "Three" },
    ],
    item: about,
    highlights: [{ id: "c", source: src("kept") }],
  });
  await expect.poll(() => kept.slice(-2)).toEqual([src("kept"), src("gone")]);
  await expect
    .poll(() => elsewhere.slice(before))
    .toEqual([expect.stringMatching(/^https:.*gone/)]);
  // A capture of it, and who presses it, know it by the address the text has.
  expect(await page.locator(".reader-image.captured").count()).toBe(1);
  await page.locator(".reader-image img").first().click();
  expect(await said()).toContainEqual({ type: "image", src: src("kept"), alt: "One" });
});

it("tells how much of a text is left, and nothing of what is played", async () => {
  const blocks: Block[] = Array.from({ length: 20 }, () => ({
    type: "paragraph",
    content: [{ text: "word ".repeat(119) }],
  }));
  const along = async () => (await said()).findLast((it) => it.type === "along");
  await draw({ byline: "Ada", blocks, item: about });
  await expect.poll(along).toMatchObject({ left: expect.stringMatching(/^(9|10) min left$/) });
  // The same count as in the line under the title.
  expect(await page.locator("#head p").first().textContent()).toBe("Ada · 10 min");
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight / 2));
  await expect.poll(along).toMatchObject({ left: expect.stringMatching(/^[3-6] min left$/) });
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect.poll(along).toMatchObject({ fraction: 1, left: null });
  await draw({ blocks, item: { ...about, type: "audio" } });
  await expect.poll(along).toMatchObject({ fraction: 0, left: null });
});

it("gives the lines the room the member chose, in each typeface", async () => {
  await fresh();
  const room = (face: string, lines: number) =>
    page.evaluate(
      ([face, lines]) => {
        (window as unknown as Bridge).inkAndWit.look(1, face, lines);
        const style = getComputedStyle(document.querySelector("#text p") as Element);
        return Number.parseFloat(style.lineHeight) / Number.parseFloat(style.fontSize);
      },
      [face, lines] as const,
    );
  expect(await room("newYork", 1)).toBeCloseTo(1.5, 2);
  expect(await room("newYork", 1.25)).toBeCloseTo(1.875, 2);
  expect(await room("spectral", 0.88)).toBeCloseTo(1.364, 2);
  await room("newYork", 1);
});

it("draws what is in sight of an enlarged page sharp, and lets go of it again", async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 700 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const phone = await context.newPage();
  const asked: URLSearchParams[] = [];
  await phone.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const name = url.pathname.slice(1);
    if (!name.startsWith("pdf/")) {
      const body = await file(`Reader/${name}`);
      return route.fulfill({ body, contentType: TYPES[name.split(".").pop() ?? ""] ?? "" });
    }
    asked.push(url.searchParams);
    return route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"/>',
    });
  });
  await phone.goto("https://app.test/index.html");
  // Two columns of 30 lines under a title that is as wide as both.
  const line = (at: number, x: number, w: number, y: number) => ({
    o: at,
    l: 1,
    x,
    y,
    w,
    h: 0.012,
  });
  const spans = [line(0, 0.1, 0.8, 0.05)];
  for (let row = 0; row < 30; row++)
    for (const x of [0.1, 0.52])
      spans.push(line(0, x, row % 7 === 6 ? 0.2 : 0.38, 0.1 + row * 0.02));
  const sheet = { width: 612, height: 792, spans };
  await phone.evaluate(
    (it) => (window as unknown as Bridge).inkAndWit.draw(it as unknown as Drawn),
    {
      title: null,
      byline: "",
      blocks: [{ type: "paragraph", content: [{ text: "x" }] }],
      highlights: [{ id: "h", rects: [{ page: 0, x: 0.52, y: 0.2, w: 0.38, h: 0.012 }] }],
      offset: null,
      item: { ...about, type: "pdf" },
      layout: { pages: [sheet, sheet] },
    },
  );
  const box = await phone.locator(".pdf-page").first().boundingBox();
  if (!box) throw new Error("no page");
  const at = (x: number, y: number) =>
    phone.evaluate(([x, y]) => (window as unknown as Bridge).inkAndWit.blockAt(x, y), [
      box.x + x * box.width,
      box.y + y * box.height,
    ] as const);
  // The column under the finger, also on the short last line of a paragraph and near the title.
  for (const [x, y] of [
    [0.6, 0.3],
    [0.55, 0.225],
    [0.6, 0.106],
  ] as const) {
    const column = await at(x, y);
    expect(column?.x).toBeCloseTo(box.x + 0.52 * box.width, 0);
    expect(column?.w).toBeCloseTo(0.38 * box.width, 0);
  }
  expect((await at(0.2, 0.3))?.x).toBeCloseTo(box.x + 0.1 * box.width, 0);
  expect((await at(0.5, 0.055))?.w).toBeCloseTo(0.8 * box.width, 0);
  expect(await at(0.5, 0.95)).toBeNull();

  const devtools = await context.newCDPSession(phone);
  const whole = asked.length;
  await devtools.send("Emulation.setPageScaleFactor", { pageScaleFactor: 3 });
  await expect.poll(() => phone.locator("canvas.pdf-detail").count()).toBe(1);
  const part = asked.slice(whole).at(-1) as URLSearchParams;
  // As many points for each of the screen's as the page has at its usual size.
  expect(Number(part.get("w"))).toBeCloseTo(box.width * 3 * 2, -1);
  expect(Number(part.get("pw"))).toBeLessThan(0.55);
  // It lies where it was drawn from, under the highlight and the words.
  const [detail, mark] = await phone.evaluate(() =>
    [".pdf-detail", ".pdf-highlight"].map((it) => {
      const { x, width } = (document.querySelector(it) as Element).getBoundingClientRect();
      return { x, width };
    }),
  );
  expect(detail?.width).toBeCloseTo(Number(part.get("pw")) * box.width, 0);
  expect(mark?.x).toBeCloseTo(box.x + 0.52 * box.width, 0);
  await devtools.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
  await expect.poll(() => phone.locator("canvas.pdf-detail").count()).toBe(0);
  await context.close();
});

it("offers the way back after a link inside the text, and takes it", async () => {
  const line = (text: string) => ({ type: "paragraph" as const, content: [{ text }] });
  const moves = () =>
    page.evaluate(() =>
      (window as unknown as Bridge).said.flatMap((it) =>
        it.type === "moved" ? [it.canGoBack] : [],
      ),
    );
  const before = (await moves()).length;
  await page.evaluate(
    (blocks) => {
      (window as unknown as Bridge).inkAndWit.draw({
        title: "A text with a list of its parts",
        byline: "example.org",
        blocks,
        highlights: [],
        offset: null,
      });
      window.scrollTo(0, 0);
    },
    [
      { type: "paragraph", content: [{ text: "To the last part", to: "last" }] },
      ...Array.from({ length: 60 }, (_, at) => line(`Line ${at} of what stands between.`)),
      { type: "heading", level: 2, content: [{ text: "The last part", id: "last" }] },
      ...Array.from({ length: 30 }, (_, at) => line(`Line ${at} of the last part.`)),
    ] as Block[],
  );
  await page.click("text=To the last part");
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
  await expect.poll(async () => (await moves()).slice(before)).toEqual([true]);
  await page.evaluate(() => (window as unknown as Bridge).inkAndWit.goBack());
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThan(50);
});
