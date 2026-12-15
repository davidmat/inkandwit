import { describe, expect, it } from "vitest";
import { extractPdf, PDF_LIMITS } from "../src/pdf";
import { helveticaWidth, makePdf, samplePaper } from "./make-pdf";

const text = (blocks: { type: string; content?: { text?: string }[] }[]) =>
  blocks.map((b) => (b.content ?? []).map((i) => i.text ?? "").join("")).join("\n");

describe("PDF extraction", () => {
  it("reads paragraphs, headings and metadata", async () => {
    const result = await extractPdf(samplePaper());
    expect(result.title).toBe("Queues for Personal Libraries");
    expect(result.author).toBe("Ada Example");
    expect(result.blocks).toEqual([
      { type: "heading", level: 2, content: [{ text: "Queues for Personal Libraries" }] },
      { type: "paragraph", content: [{ text: "Saving should never wait for extraction." }] },
      {
        type: "paragraph",
        content: [
          {
            text: "Each stage runs from a queue and can be re-tried without losing what came before.",
          },
        ],
      },
      { type: "paragraph", content: [{ text: "Highlights are drawn over the original page." }] },
    ]);
  });

  it("places each run of the text model on its page", async () => {
    const result = await extractPdf(samplePaper());
    const model = text(result.blocks as never);
    expect(result.layout.pages).toHaveLength(2);
    const [first, second] = result.layout.pages;
    expect(first?.width).toBe(612);
    // Every span covers exactly the text it says it does.
    for (const page of result.layout.pages)
      for (const span of page.spans)
        expect(model.slice(span.o, span.o + span.l).length).toBe(span.l);
    const span = second?.spans[0];
    expect(model.slice(span?.o, (span?.o ?? 0) + (span?.l ?? 0))).toBe(
      "Highlights are drawn over the original page.",
    );
    expect(span?.x).toBeCloseTo(100 / 612, 3);
    // The box's top is a type size above the baseline.
    expect(span?.y).toBeCloseTo((200 - 12) / 792, 3);
    expect(span?.h).toBeCloseTo(12 / 792, 3);
    expect(span?.w).toBeCloseTo(
      helveticaWidth("Highlights are drawn over the original page.", 12) / 612,
      2,
    );
    // The wrapped line's second half starts right after the hyphen.
    const tried = first?.spans.find((s) => model.slice(s.o).startsWith("tried"));
    expect(model.slice((tried?.o ?? 0) - 3, tried?.o)).toBe("re-");
    expect(tried?.y).toBeCloseTo((173 - 11) / 792, 3);
  });
});

describe("PDF limits (#251)", () => {
  const page = (text: string) => ({ texts: [{ text, x: 72, y: 72, size: 12 }] });
  const three = () => makePdf([page("Page one."), page("Page two."), page("Page three.")]);

  it("reads no more pages than the limit", async () => {
    const pdf = await extractPdf(three(), { ...PDF_LIMITS, pages: 2 });
    expect(pdf.layout.pages).toHaveLength(2);
    expect(pdf).toMatchObject({ pageCount: 3, truncated: true });
    expect(pdf.blocks).toEqual([
      { type: "paragraph", content: [{ text: "Page one." }] },
      { type: "paragraph", content: [{ text: "Page two." }] },
    ]);
  });

  it("stops before the page that passes the text-run limit", async () => {
    const pdf = await extractPdf(three(), { ...PDF_LIMITS, runs: 1 });
    expect(pdf.layout.pages).toHaveLength(1);
    expect(pdf).toMatchObject({ pageCount: 3, truncated: true });
  });

  it("can read the same file again after a failed and a finished extraction", async () => {
    const bytes = three();
    await expect(extractPdf(new Uint8Array([1, 2, 3]))).rejects.toThrow();
    await extractPdf(bytes);
    expect(await extractPdf(bytes)).toMatchObject({ pageCount: 3, truncated: false });
    expect((await extractPdf(bytes)).layout.pages).toHaveLength(3);
  });
});
