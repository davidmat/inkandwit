// @vitest-environment node
/**
 * The reader in the built app, under its own content policy (#894 to #898): PDFs whose pictures and
 * characters need PDF.js's own files, and what a text asks for when it holds no code or formula.
 */
import { contentText } from "@library/reader";
import type { Block } from "@library/schema";
import type { Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { helveticaWidth, makePdf } from "../../../packages/extractor/test/make-pdf.ts";
import { PAPER_FILE } from "../screens/reader/paper.ts";
import { type BuiltApp, openControlled, startBuiltApp } from "./built-app";

vi.setConfig({ testTimeout: 90_000 });

/** A fax-coded (CCITT group 4) scan, 200 by 260: black from (40, 40) to (160, 120), else white. */
const SCAN = Buffer.from(
  `26a1922${"f".repeat(20)}20d9b5a${"f".repeat(80)}c7${"f".repeat(68)}e0020020`,
  "hex",
);
/** A green JPEG 2000 picture, 64 by 64. */
const JPX = Buffer.from(
  "/0//UQAvAAAAAABAAAAAQAAAAAAAAAAAAAAAQAAAAEAAAAAAAAAAAAADBwEBBwEBBwEB/1IADAAAAAEAAQQEAAH/XAAHQEBISFD/ZAAlAAFDcmVhdGVkIGJ5IE9wZW5KUEVHIHZlcnNpb24gMi41LjT/kAAKAAAAAAAsAAH/k84cEVBUr/9/98cOFABcr/9vj84cEVBUr/9vj4CAgP/Z",
  "base64",
);

/** One page of 400 by 400 points with a fax-coded scan, a JPEG 2000 picture and Japanese words. */
function scannedPdf(): Uint8Array {
  const stream = (dict: string, data: Buffer) =>
    Buffer.concat([
      Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`),
      data,
      Buffer.from("\nendstream"),
    ]);
  const drawn = Buffer.from(
    "q 200 0 0 260 0 140 cm /Scan Do Q q 100 0 0 100 250 250 cm /Photo Do Q BT /F1 40 Tf 40 60 Td <65E5672C8A9E> Tj ET",
  );
  const objects = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    Buffer.from(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Contents 4 0 R /Resources << /XObject << /Scan 5 0 R /Photo 6 0 R >> /Font << /F1 7 0 R >> >> >>",
    ),
    stream("", drawn),
    stream(
      "/Type /XObject /Subtype /Image /Width 200 /Height 260 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns 200 /Rows 260 /BlackIs1 true >>",
      SCAN,
    ),
    stream(
      "/Type /XObject /Subtype /Image /Width 64 /Height 64 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /JPXDecode",
      JPX,
    ),
    Buffer.from(
      "<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiMin-W3 /Encoding /UniJIS-UCS2-H /DescendantFonts [8 0 R] >>",
    ),
    Buffer.from(
      "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiMin-W3 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /DW 1000 /FontDescriptor 9 0 R >>",
    ),
    Buffer.from(
      "<< /Type /FontDescriptor /FontName /HeiseiMin-W3 /Flags 4 /FontBBox [-123 -257 1001 910] /ItalicAngle 0 /Ascent 709 /Descent -241 /CapHeight 709 /StemV 69 >>",
    ),
  ];
  const parts: Uint8Array<ArrayBuffer>[] = [Buffer.from("%PDF-1.5\n")];
  const offsets: number[] = [];
  let at = parts[0]?.length ?? 0;
  const put = (part: Uint8Array<ArrayBuffer>) => {
    parts.push(part);
    at += part.length;
  };
  objects.forEach((object, i) => {
    offsets.push(at);
    put(Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), object, Buffer.from("\nendobj\n")]));
  });
  const start = at;
  const rows = offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  put(
    Buffer.from(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${rows}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`,
    ),
  );
  return Buffer.concat(parts);
}

const SCAN_LAYOUT = { pages: [{ width: 400, height: 400, spans: [] }] };

/** Waits until the black of the scan and the green of the picture are both on the page. */
async function expectDrawn(page: Page) {
  const seen = () =>
    page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>(".pdf-page canvas");
      if (!canvas) return document.body.textContent.slice(0, 400);
      const at = (x: number, y: number) => {
        const [red = 0, green = 0, blue = 0, alpha = 0] =
          canvas
            .getContext("2d")
            ?.getImageData(Math.floor(canvas.width * x), Math.floor(canvas.height * y), 1, 1)
            .data ?? [];
        if (!alpha) return "nothing";
        if (Math.max(red, green, blue) < 40) return "black";
        return green > 130 && Math.max(red, blue) < 90 ? "green" : `${red} ${green} ${blue}`;
      };
      return { scan: at(0.25, 0.2), photo: at(0.75, 0.25) };
    });
  await expect.poll(seen, { timeout: 20_000 }).toEqual({ scan: "black", photo: "green" });
  expect(await page.locator(".pdf-failed").count()).toBe(0);
}

let app: BuiltApp;
const options: { pdf: Uint8Array; heldAfter?: number } = { pdf: PAPER_FILE };

beforeAll(async () => {
  app = await startBuiltApp({ main: {} }, options);
}, 180_000);

afterEach(() => {
  delete options.heldAfter;
});

afterAll(async () => {
  await app?.close();
});

const scanned = (_method: string, path: string) =>
  path === "/items/p1/layout" ? { status: 200, body: SCAN_LAYOUT } : undefined;

/** A report of 500 pages of 50 lines, over two megabytes, and where its words are. */
function longReport() {
  let offset = 0;
  const line = (page: number, n: number) =>
    `Page ${page + 1}, line ${n + 1}: what was counted in the year before, and by whom it was done.`;
  const pages = Array.from({ length: 500 }, (_, page) => ({
    texts: Array.from({ length: 50 }, (_, n) => ({
      text: line(page, n),
      x: 60,
      y: 80 + n * 13,
      size: 10,
    })),
  }));
  const layout = {
    pages: pages.map(({ texts }) => ({
      width: 612,
      height: 792,
      spans: texts.map(({ text, x, y, size }) => {
        const o = offset;
        offset += text.length + 1;
        return {
          o,
          l: text.length,
          x: x / 612,
          y: (y - size * 0.8) / 792,
          w: helveticaWidth(text, size) / 612,
          h: size / 792,
        };
      }),
    })),
  };
  const blocks = pages.flatMap(({ texts }) =>
    texts.map(({ text }) => ({ type: "paragraph", content: [{ text }] })),
  );
  return { file: makePdf(pages), layout, blocks };
}

describe("a PDF in the built app", () => {
  it("shows its first page, and its last, before the file has come in (#1116)", async () => {
    const { file, layout, blocks } = longReport();
    options.pdf = file;
    options.heldAfter = 100_000;
    app.answer = (_method, path) =>
      path === "/items/p1/layout"
        ? { status: 200, body: layout }
        : path === "/items/p1/content"
          ? {
              status: 200,
              body: {
                itemId: "p1",
                blocks,
                extractor: { name: "pdf", version: "1" },
                quality: 0.9,
                missing: "Page 501 of this PDF was left out: it is too long.",
              },
            }
          : undefined;
    const context = await app.browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    let read = 0;
    page.on("response", (r) => {
      if (r.status() === 206) read += Number(r.headers()["content-length"]);
    });
    await page.goto(`${app.origin}/items/p1`);
    const inked = (index: number) =>
      page.evaluate((n) => {
        const canvas = document.querySelector<HTMLCanvasElement>(
          `.pdf-page[data-page="${n}"] canvas[width]`,
        );
        if (!canvas?.width) return false;
        const { data } = canvas
          .getContext("2d")
          ?.getImageData(0, 0, canvas.width, canvas.height) ?? { data: [] };
        return data.some((value, at) => at % 4 === 0 && value < 100 && (data[at + 3] ?? 0) > 200);
      }, index);
    await expect.poll(() => inked(0), { timeout: 30_000 }).toBe(true);
    expect(read).toBeLessThan(file.length / 2);
    await page.getByText("Page 501 of this PDF was left out").waitFor();
    const laid = () => page.locator(".pdf-text-layer").count();
    expect(await laid()).toBeLessThan(6);
    await page.evaluate(() => document.querySelector('[data-page="499"]')?.scrollIntoView());
    await expect.poll(() => inked(499), { timeout: 30_000 }).toBe(true);
    await page.getByText("Page 500, line 1:").first().waitFor();
    await expect.poll(laid).toBeLessThan(6);
    await context.close();
  });

  it("draws a fax-coded scan, a JPEG 2000 picture and a Japanese file's characters (#894)", async () => {
    options.pdf = scannedPdf();
    app.answer = scanned;
    const context = await app.browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    const refused: string[] = [];
    const files: string[] = [];
    page.on("console", (m) => /Content Security Policy/i.test(m.text()) && refused.push(m.text()));
    context.on("response", (r) => {
      if (r.url().includes("/assets/pdfjs-")) files.push(`${r.status()} ${r.url()}`);
    });
    await page.goto(`${app.origin}/items/p1`);
    await expectDrawn(page);
    expect(files.filter((line) => !line.startsWith("200 "))).toEqual([]);
    expect(files.join("\n")).toMatch(/cmaps\/UniJIS-UCS2-H/);
    expect(refused).toEqual([]);
    await context.close();
  });

  it("draws a scan that was read ahead with no connection (#894)", async () => {
    options.pdf = scannedPdf();
    app.answer = scanned;
    const { context, page } = await openControlled(app);
    // Seen once with the service worker in charge.
    await page.reload();
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const found: string[] = [];
            for (const name of await caches.keys())
              for (const request of await (await caches.open(name)).keys())
                found.push(new URL(request.url).pathname);
            return found.join("\n");
          }),
        { timeout: 30_000 },
      )
      .toContain("/items/p1/file");
    await page.waitForLoadState("networkidle");
    await context.setOffline(true);
    await page.goto(`${app.origin}/items/p1`);
    await expectDrawn(page);
    await context.close();
  });

  it("gives the page the room beside its details, and keeps words on the picture at any width (#895)", async () => {
    options.pdf = PAPER_FILE;
    app.answer = undefined;
    const context = await app.browser.newContext({
      viewport: { width: 1440, height: 900 },
      serviceWorkers: "block",
    });
    const page = await context.newPage();
    await page.goto(`${app.origin}/items/p1`);
    const box = page.locator(".pdf-page").first();
    await box.locator("canvas[width]").waitFor();
    const details = page.getByRole("button", { name: "Details" });
    if ((await details.getAttribute("aria-pressed")) !== "true") await details.click();
    await page.locator(".rail-contents, .item-details, aside").first().waitFor();
    expect((await box.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(760);

    await page.setViewportSize({ width: 820, height: 900 });
    // The title's line of the text layer, against where its letters are drawn.
    const off = () =>
      box.evaluate((element) => {
        const page = element.getBoundingClientRect();
        const line = [...element.querySelectorAll("[data-o]")].find((e) =>
          e.textContent?.startsWith("Attention is all"),
        );
        const canvas = element.querySelector("canvas");
        const sheet = canvas?.getBoundingClientRect();
        const at = line?.getBoundingClientRect();
        if (!at || !sheet || !canvas) return null;
        return {
          left: Math.abs(at.left - page.left - (168 / 612) * page.width),
          width: at.width / page.width,
          sheet: Math.abs(sheet.width - page.width),
          sharp: canvas.width / (sheet.width * devicePixelRatio),
        };
      });
    await expect.poll(async () => (await off())?.sharp ?? 0).toBeGreaterThan(0.98);
    const found = await off();
    expect(found?.left).toBeLessThan(2);
    expect(found?.sheet).toBeLessThan(2);
    const title = helveticaWidth("Attention is all you need", 24) / 612;
    expect(Math.abs((found?.width ?? 0) - title)).toBeLessThan(0.015);
    await context.close();
  });

  it("marks with the day's pink in both themes, on a sheet that stays white (#898)", async () => {
    options.pdf = PAPER_FILE;
    app.answer = undefined;
    for (const colorScheme of ["light", "dark"] as const) {
      const context = await app.browser.newContext({ colorScheme, serviceWorkers: "block" });
      const page = await context.newPage();
      await page.goto(`${app.origin}/items/p1`);
      const mark = page.locator(".pdf-page [data-highlight]").first();
      await mark.waitFor();
      expect(await mark.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(
        "rgb(255, 196, 222)",
      );
      await context.close();
    }
  });
});

describe("what a text asks for", () => {
  const withBlocks = (blocks: unknown[]) => (_method: string, path: string) =>
    path === "/items/a2/content"
      ? {
          status: 200,
          body: {
            itemId: "a2",
            blocks,
            extractor: { name: "defuddle", version: "1" },
            quality: 0.9,
          },
        }
      : undefined;
  const words = (text: string) => ({ type: "paragraph", content: [{ text }] });

  it("is neither library without code and formulas, and both with them, offline too (#896)", async () => {
    options.pdf = PAPER_FILE;
    app.answer = withBlocks([words("Only words.")]);
    const plain = await app.browser.newContext({ serviceWorkers: "block" });
    const page = await plain.newPage();
    const asked: string[] = [];
    page.on("request", (r) => asked.push(new URL(r.url()).pathname));
    await page.goto(`${app.origin}/items/a2`);
    await page.getByText("Only words.").waitFor();
    await page.waitForLoadState("networkidle");
    expect(asked.filter((path) => /^\/assets\/.*(katex|highlight|paint)/i.test(path))).toEqual([]);
    await plain.close();

    app.answer = withBlocks([
      words("Code and a formula."),
      { type: "code", language: "python", text: "def f(x):\n    return x" },
      { type: "math", latex: "x^2 + 1" },
    ]);
    const { context, page: kept } = await openControlled(app);
    const painted = async () => {
      await kept.locator(".reader .hljs-keyword").first().waitFor();
      await kept.locator(".reader .katex").first().waitFor();
      // Its own stylesheet is there: a formula without it shows its parts twice.
      expect(
        await kept
          .locator(".reader .katex")
          .first()
          .evaluate((element) => getComputedStyle(element).fontFamily),
      ).toMatch(/KaTeX/);
    };
    await kept.goto(`${app.origin}/items/a2`);
    await painted();
    await kept.waitForLoadState("networkidle");
    await context.setOffline(true);
    await kept.reload();
    await painted();
    await context.close();
  });

  it("opens a kept place at the same line before and after the pictures above it load (#1103)", async () => {
    const pictures = [1, 2, 3].map((n) => ({
      type: "image",
      src: `https://slow.example/${n}.svg`,
      alt: "",
      width: 1200,
      height: 800,
    }));
    const lines = Array.from({ length: 60 }, (_, n) => words(`Line ${n} of the text.`));
    const blocks = [words("First."), ...pictures, words("The kept line."), ...lines];
    app.answer = withBlocks(blocks);
    const context = await app.browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    let load = () => {};
    const held = new Promise<void>((done) => {
      load = done;
    });
    await page.route("https://slow.example/**", async (route) => {
      await held;
      await route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800"/></svg>',
      });
    });
    await page.route(
      (url) => url.pathname.endsWith("/items/a2"),
      async (route) => {
        if (route.request().resourceType() === "document") return route.fallback();
        const response = await route.fetch();
        const item = await response.json();
        // "First." and a separator; the pictures hold no text.
        item.readingOffset = contentText(blocks as Block[]).indexOf("The kept line.");
        await route.fulfill({ response, json: item });
      },
    );
    await page.goto(`${app.origin}/items/a2`);
    const line = page.getByText("The kept line.");
    await line.waitFor();
    const stands = () =>
      line.evaluate((element) => ({
        inWindow: Math.round(element.getBoundingClientRect().top),
        inPage: Math.round(element.getBoundingClientRect().top + window.scrollY),
      }));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
    const before = await stands();
    load();
    await page.waitForFunction(() =>
      [...document.querySelectorAll<HTMLImageElement>(".reader img")].every(
        (img) => img.complete && img.naturalWidth > 0,
      ),
    );
    expect(await stands()).toEqual(before);
    await context.close();
  });

  it("moves to a note and back inside the text, with the address as it was (#1102)", async () => {
    app.answer = withBlocks([
      {
        type: "paragraph",
        content: [
          { text: "the end", to: "end" },
          { text: ", or a claim" },
          { text: "1", id: "ref", to: "note" },
        ],
      },
      ...Array.from({ length: 60 }, (_, n) => words(`Line ${n} of the text.`)),
      { type: "heading", level: 2, content: [{ text: "Last words", id: "end" }] },
      {
        type: "paragraph",
        content: [
          { text: "The note. ", id: "note" },
          { text: "↩", to: "ref" },
        ],
      },
    ]);
    const context = await app.browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    await page.goto(`${app.origin}/items/a2`);
    const note = page.getByText("The note.");
    await note.waitFor();
    const address = page.url();
    const number = page.getByRole("link", { name: "1", exact: true });
    const inSight = (at: typeof note) =>
      at.evaluate((element) => {
        const { top } = element.getBoundingClientRect();
        return top >= 0 && top < window.innerHeight;
      });
    await number.click();
    await expect.poll(() => inSight(note)).toBe(true);
    await page.getByRole("link", { name: "↩" }).press("Enter");
    await expect.poll(() => inSight(number)).toBe(true);
    expect(await page.getByRole("button", { name: "Go back" }).count()).toBe(0);
    await page.getByRole("link", { name: "the end" }).press("Enter");
    await expect.poll(() => inSight(page.getByText("Last words"))).toBe(true);
    await page.getByRole("button", { name: "Go back" }).click();
    await expect.poll(() => inSight(number)).toBe(true);
    expect(page.url()).toBe(address);
    await context.close();
  });
});
