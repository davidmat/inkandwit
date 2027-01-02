import type { Block, PdfLayout } from "@library/schema";
import { describe, expect, it, vi } from "vitest";
import {
  contentText,
  drawPageHighlights,
  formatTime,
  PdfTextLayer,
  ReaderView,
  rangeToPosition,
  rectsFor,
  timeAt,
} from "../src/index";

const TRANSCRIPT: Block[] = [
  { type: "heading", level: 1, content: [{ text: "A talk" }] },
  { type: "heading", level: 2, content: [{ text: "Transcript" }] },
  {
    type: "paragraph",
    content: [{ text: "First passage, ten words long." }],
    time: { start: 0, end: 10 },
  },
  { type: "paragraph", content: [{ text: "Second passage." }], time: { start: 70, end: 85 } },
];

describe("transcripts", () => {
  it("maps a span of the transcript to the time it is spoken at", () => {
    const text = contentText(TRANSCRIPT);
    const second = text.indexOf("Second passage.");
    expect(timeAt(TRANSCRIPT, { start: second, end: second + 6 })).toEqual({ start: 70, end: 76 });
    // Across passages: from inside the first to the end of the second.
    const first = text.indexOf("passage, ten");
    expect(timeAt(TRANSCRIPT, { start: first, end: second + 15 })).toEqual({ start: 2, end: 85 });
    // Outside the transcript there is no time.
    expect(timeAt(TRANSCRIPT, { start: 0, end: 6 })).toBeNull();
  });

  it("shows each passage's time and plays from it when clicked, but not after a selection", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const onTimeClick = vi.fn();
    const view = new ReaderView(root, TRANSCRIPT, { onTimeClick });
    const passages = root.querySelectorAll<HTMLElement>("p.reader-timed");
    expect([...passages].map((p) => p.dataset.time)).toEqual(["0:00", "1:10"]);
    // The time is not part of the text, so selections and highlights are unchanged.
    expect(root.textContent).not.toContain("1:10");
    (passages[1] as HTMLElement).click();
    expect(onTimeClick).toHaveBeenCalledWith(70);
    const range = document.createRange();
    range.selectNodeContents(passages[0] as HTMLElement);
    document.getSelection()?.addRange(range);
    (passages[0] as HTMLElement).click();
    expect(onTimeClick).toHaveBeenCalledTimes(1);
    document.getSelection()?.removeAllRanges();
    view.destroy();
  });

  it("formats times as m:ss and h:mm:ss", () => {
    expect(formatTime(5.7)).toBe("0:05");
    expect(formatTime(754)).toBe("12:34");
    expect(formatTime(3723)).toBe("1:02:03");
  });
});

// Text model "Alpha beta\nGamma": two runs on line one of page one, one run on page two.
const PDF_TEXT = "Alpha beta\nGamma";
const LAYOUT: PdfLayout = {
  pages: [
    {
      width: 600,
      height: 800,
      spans: [
        { o: 0, l: 5, x: 0.1, y: 0.1, w: 0.1, h: 0.02 },
        { o: 6, l: 4, x: 0.21, y: 0.1, w: 0.08, h: 0.02 },
      ],
    },
    { width: 600, height: 800, spans: [{ o: 11, l: 5, x: 0.5, y: 0.5, w: 0.2, h: 0.03 }] },
  ],
};

describe("PDF pages", () => {
  it("turns a span of the text into rectangles on the pages", () => {
    // "pha be": part of the first run and of the second, joined on one line.
    expect(rectsFor(LAYOUT, { start: 2, end: 8 })).toEqual([
      { page: 0, x: 0.14, y: 0.1, w: 0.11, h: 0.02 },
    ]);
    expect(rectsFor(LAYOUT, { start: 6, end: 16 })).toEqual([
      { page: 0, x: 0.21, y: 0.1, w: 0.08, h: 0.02 },
      { page: 1, x: 0.5, y: 0.5, w: 0.2, h: 0.03 },
    ]);
  });

  it("joins overlapping and right-to-left runs into one rectangle around both (#296)", () => {
    const page = (spans: PdfLayout["pages"][number]["spans"]): PdfLayout => ({
      pages: [{ width: 600, height: 800, spans }],
    });
    // Right to left: the second run lies left of the first, and the first is given with a
    // negative width (its x is where its text starts, on the right).
    const rtl = page([
      { o: 0, l: 4, x: 0.5, y: 0.1, w: -0.1, h: 0.02 },
      { o: 5, l: 4, x: 0.29, y: 0.1, w: 0.1, h: 0.02 },
    ]);
    expect(rectsFor(rtl, { start: 0, end: 2 })).toEqual([
      { page: 0, x: 0.45, y: 0.1, w: 0.05, h: 0.02 },
    ]);
    expect(rectsFor(rtl, { start: 0, end: 9 })).toEqual([
      { page: 0, x: 0.29, y: 0.1, w: 0.21, h: 0.02 },
    ]);
    // Overlapping runs a little apart in height: the box covers both.
    const overlap = page([
      { o: 0, l: 4, x: 0.1, y: 0.1, w: 0.2, h: 0.02 },
      { o: 4, l: 2, x: 0.15, y: 0.105, w: 0.05, h: 0.02 },
    ]);
    expect(rectsFor(overlap, { start: 0, end: 6 })).toEqual([
      { page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.025 },
    ]);
  });

  it("lays selectable text over a page that maps selections to text positions", () => {
    const layer = new PdfTextLayer(document, LAYOUT, 0, PDF_TEXT);
    document.body.appendChild(layer.element);
    const spans = layer.element.querySelectorAll("span");
    expect([...spans].map((s) => s.textContent)).toEqual(["Alpha", "beta"]);
    expect((spans[1] as HTMLElement).style.left).toBe("21%");
    // Its size hangs on the page's width alone, so a page that is resized takes its words along.
    expect((spans[0] as HTMLElement).style.fontSize).toMatch(
      /^calc\(.*var\(--pdf-page-width\).*\)$/,
    );
    const range = document.createRange();
    range.setStart(spans[0]?.firstChild as Text, 2);
    range.setEnd(spans[1]?.firstChild as Text, 2);
    expect(rangeToPosition(layer.element, range)).toEqual({ start: 2, end: 8 });
    layer.element.remove();
  });

  it("draws a page's highlights from their rectangles", () => {
    const overlay = document.createElement("div");
    drawPageHighlights(overlay, 1, [
      { id: "h1", rects: rectsFor(LAYOUT, { start: 6, end: 16 }), hasNote: true },
    ]);
    const boxes = overlay.querySelectorAll<HTMLElement>(".pdf-highlight");
    expect(boxes).toHaveLength(1);
    expect(boxes[0]?.dataset.highlight).toBe("h1");
    expect(boxes[0]?.classList.contains("has-note")).toBe(true);
    expect(boxes[0]?.style.top).toBe("50%");
    expect(boxes[0]?.style.width).toBe("20%");
  });
});
