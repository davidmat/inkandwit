import { describe, expect, it } from "vitest";
import { UnreadableFile } from "../src/file-faults";
import { extractPdf, PDF_LIMITS } from "../src/pdf";
import { helveticaWidth, makePdf, type PdfText, samplePaper } from "./make-pdf";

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
            text: "Each stage runs from a queue and can be retried without losing what came before.",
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
    // The word broken at the line's end is whole in the text, and its halves are where they stand.
    const broken = first?.spans.find((s) => model.slice(s.o).startsWith("Each stage"));
    expect(model.slice(broken?.o, (broken?.o ?? 0) + (broken?.l ?? 0))).toMatch(/can be re$/);
    const tried = first?.spans.find((s) => model.slice(s.o).startsWith("tried"));
    expect(model.slice((tried?.o ?? 0) - 3, tried?.o)).toBe(" re");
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

  it("reads no words past the text-run limit, and keeps the pages", async () => {
    const pdf = await extractPdf(three(), { ...PDF_LIMITS, runs: 1 });
    expect(pdf).toMatchObject({ pageCount: 3, truncated: false, pagesRead: 1 });
    expect(pdf.layout.pages.map((p) => p.spans.length)).toEqual([1, 0, 0]);
  });

  it("reads no more text than an item holds, and keeps the pages", async () => {
    const pdf = await extractPdf(three(), { ...PDF_LIMITS, textBytes: 22 });
    expect(pdf).toMatchObject({ pagesRead: 2 });
    expect(pdf.layout.pages).toHaveLength(3);
    expect(text(pdf.blocks as never)).toBe("Page one.\nPage two.");
  });

  it("holds the file once while it reads it", async () => {
    const bytes = three();
    await extractPdf(bytes);
    // PDF.js was given the buffer itself: nothing of it is left here.
    expect(bytes.byteLength).toBe(0);
  });

  it("can read the same file again after a failed and a finished extraction", async () => {
    const bytes = three();
    await expect(extractPdf(new Uint8Array([1, 2, 3]))).rejects.toThrow();
    await extractPdf(bytes.slice());
    expect(await extractPdf(bytes.slice())).toMatchObject({ pageCount: 3, truncated: false });
    expect((await extractPdf(bytes.slice())).layout.pages).toHaveLength(3);
  });
});

/** Each block as a line: its kind, or a heading's level, and its text. */
const shown = (blocks: { type: string; level?: number; content?: { text?: string }[] }[]) =>
  blocks.map((b) => `${b.level ? `h${b.level}` : "p"} ${text([b])}`);
const lines = (texts: string[], y: number, leading: number, more: Partial<PdfText> = {}) =>
  texts.map((t, i) => ({ text: t, x: 72, y: y + i * leading, size: 12, ...more }));

describe("a file that can never be read (#1109)", () => {
  const fault = (bytes: Uint8Array) =>
    extractPdf(bytes).then(
      () => null,
      (error) => (error instanceof UnreadableFile ? error.fault : error),
    );
  const paper = () => samplePaper();

  it("tells a password from a damaged file", async () => {
    const hex = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    const locked = new TextDecoder()
      .decode(paper())
      .replace(
        /trailer\n<< /,
        `trailer\n<< /Encrypt << /Filter /Standard /V 1 /R 2 /O <${hex}> /U <${hex}> /P -4 >> /ID [<${hex.slice(0, 32)}> <${hex.slice(0, 32)}>] `,
      );
    expect(await fault(new TextEncoder().encode(locked))).toBe("password");
    expect(await fault(paper().slice(0, 600))).toBe("damaged");
    expect(await fault(new TextEncoder().encode("<html>Sign in to read</html>"))).toBe("damaged");
    expect(await fault(new Uint8Array(0))).toBe("damaged");
  });
});

describe("the title of a PDF (#1113)", () => {
  const titled = async (title?: string, extra: PdfText[] = []) =>
    (
      await extractPdf(
        makePdf(
          [
            {
              texts: [
                { text: "Conference Proceedings 2026", x: 72, y: 40, size: 9 },
                ...extra,
                { text: "The Visible Title", x: 72, y: 90, size: 20 },
                { text: "Of The Paper", x: 72, y: 113, size: 20 },
                ...lines(["Body text of the first paragraph goes here and is long."], 150, 14),
              ],
            },
          ],
          title === undefined ? {} : { title },
        ),
      )
    ).title;

  it.each([
    "untitled",
    "Untitled-1",
    "paper.dvi",
    "main.pdf",
    "main",
    "draft_v3",
    "1706.03762",
    "Slide 1",
    "PowerPoint Presentation",
    "Microsoft Word - draft_v3_final.docx",
    "  ",
  ])("is the largest type of the first page when the file says %j", async (title) => {
    expect(await titled(title)).toBe("The Visible Title Of The Paper");
  });

  it("is what the file says when that is a title", async () => {
    expect(await titled("Quiet Libraries")).toBe("Quiet Libraries");
    expect(await titled("Leviathan")).toBe("Leviathan");
  });

  it("is not a stamp up the side of the page, nor the journal's name over it", async () => {
    expect(
      await titled(undefined, [
        { text: "arXiv:2301.00001v1 [cs.LG] 1 Jan 2023", x: 30, y: 500, size: 22, turned: true },
        { text: "Journal of Quiet", x: 72, y: 60, size: 26 },
        { text: "Journal of Quiet 12 (2026) 1-9", x: 300, y: 30, size: 8 },
      ]),
    ).toBe("The Visible Title Of The Paper");
  });

  it("takes no login name for an author", async () => {
    const by = async (author: string) => (await extractPdf(makePdf([], { author }))).author;
    expect(await by("user")).toBeNull();
    expect(await by("jdoe3")).toBeNull();
    expect(await by("Ada Example")).toBe("Ada Example");
  });
});

describe("paragraphs (#1114)", () => {
  const report = [
    "A report is written in a word processor with wider spacing,",
    "so each line of one paragraph stands a little further from",
    "the line before it than a typeset paper's lines do.",
  ];

  it.each([13.8, 20.7, 27.6])(
    "keeps a paragraph's lines together at %d points",
    async (leading) => {
      const { blocks } = await extractPdf(
        makePdf([
          { texts: [...lines(report, 100, leading), ...lines(report, 112 + 3 * leading, leading)] },
        ]),
      );
      expect(blocks).toHaveLength(2);
    },
  );

  it("parts paragraphs that only their first line's place tells", async () => {
    const { blocks } = await extractPdf(
      makePdf([
        {
          texts: [
            ...lines(
              ["The first paragraph of the page goes on to its", "second line, and ends."],
              100,
              14,
            ),
            ...lines(["The next one stands in a little and goes on"], 128, 14, { x: 90 }),
            ...lines(["to the edge again on its second line."], 142, 14),
          ],
        },
      ]),
    );
    expect(blocks).toHaveLength(2);
  });

  it("keeps running headers and page numbers out, and a sentence whole over the page's end", async () => {
    const page = (n: number, texts: string[]) => ({
      texts: [
        { text: `Journal of Quiet Libraries ${n} (2026)`, x: 72, y: 40, size: 9 },
        ...lines(texts, 100, 14),
        { text: String(n), x: 300, y: 760, size: 9 },
      ],
    });
    const { blocks, layout } = await extractPdf(
      makePdf([
        page(11, [
          "The first sentence of a paragraph that runs",
          "over the end of the page and is not",
        ]),
        page(12, ["finished until the second page of the paper.", "It ends here."]),
        page(13, ["A third page with one line."]),
      ]),
    );
    const model = text(blocks as never);
    expect(model).toBe(
      "The first sentence of a paragraph that runs over the end of the page and is not finished until the second page of the paper. It ends here.\nA third page with one line.",
    );
    // Each half of the paragraph is placed on the page it is drawn on.
    expect(layout.pages.map((p) => p.spans.map((s) => model.slice(s.o, s.o + 5)))).toEqual([
      ["The f", "over "],
      ["finis", "It en"],
      ["A thi"],
    ]);
  });

  it("leaves a page's own number and last line where nothing repeats", async () => {
    const { blocks } = await extractPdf(
      makePdf([{ texts: [...lines(["A letter."], 100, 14), ...lines(["Yours, Ada"], 760, 14)] }]),
    );
    expect(text(blocks as never)).toBe("A letter.\nYours, Ada");
  });

  it("joins a word broken at a line's end, and keeps a hyphen that is its own", async () => {
    const { blocks } = await extractPdf(
      makePdf([
        {
          texts: lines(
            [
              "The extrac-",
              "tion of a well-",
              "known text with a state-of-the-",
              "art reader, and data-",
              "driven ones: data is driven here, and Trace-",
              "Monkey is TraceMonkey.",
            ],
            100,
            14,
          ),
        },
      ]),
    );
    expect(text(blocks as never)).toBe(
      "The extraction of a well-known text with a state-of-the-art reader, and data-driven ones: data is driven here, and TraceMonkey is TraceMonkey.",
    );
  });

  it("reads two columns drawn row by row one after the other, and a table by its rows", async () => {
    const row = (y: number, ...cells: [number, string][]) =>
      cells.map(([x, t]) => ({ text: t, x, y, size: 10 }));
    const columns = await extractPdf(
      makePdf([
        {
          texts: [
            ...row(100, [72, "Left column line one"], [320, "Right column line one"]),
            ...row(112, [72, "left column line two"], [320, "right column line two"]),
            ...row(124, [72, "left column ends."], [320, "right column ends."]),
          ],
        },
      ]),
    );
    expect(text(columns.blocks as never)).toBe(
      "Left column line one left column line two left column ends.\nRight column line one right column line two right column ends.",
    );
    const table = await extractPdf(
      makePdf([
        {
          texts: [
            ...row(100, [72, "Model"], [200, "BLEU"], [300, "Cost"]),
            ...row(112, [72, "Transformer"], [200, "28.4"], [300, "2.3"]),
          ],
        },
      ]),
    );
    expect(text(table.blocks as never)).toBe("Model BLEU Cost\nTransformer 28.4 2.3");
  });

  it("gives each entry of a list a block of its own", async () => {
    const { blocks } = await extractPdf(
      makePdf([
        { texts: lines(["1. First item", "2. Second item", "goes on", "3. Third"], 100, 14) },
      ]),
    );
    expect(text(blocks as never)).toBe("1. First item\n2. Second item goes on\n3. Third");
  });
});

describe("headings and links (#1114)", () => {
  const sentence = "We closed the door and asked every reader to whisper softly.";

  it("knows a heading by its size or its type, and how high it stands", async () => {
    const { blocks } = await extractPdf(
      makePdf([
        {
          texts: [
            { text: "Quiet Libraries", x: 72, y: 80, size: 20 },
            { text: "1 Introduction", x: 72, y: 120, size: 12 },
            ...lines([sentence, sentence], 134, 12, { size: 10 }),
            { text: "1.1 Method", x: 72, y: 158, size: 10, bold: true },
            ...lines([sentence, sentence], 170, 12, { size: 10 }),
          ],
        },
      ]),
    );
    expect(shown(blocks as never)).toEqual([
      "h2 Quiet Libraries",
      "h3 1 Introduction",
      `p ${sentence} ${sentence}`,
      "h4 1.1 Method",
      `p ${sentence} ${sentence}`,
    ]);
  });

  it("takes its headings from the document's own outline", async () => {
    const page = (title: string) => ({
      texts: lines([title, sentence], 100, 14),
    });
    const { blocks } = await extractPdf(
      makePdf([page("Chapter 1 The Door"), page("the room")], {}, [
        { title: "The Door", page: 0 },
        { title: "The room", page: 1, inner: true },
        { title: "Nowhere", page: 1 },
      ]),
    );
    expect(shown(blocks as never)).toEqual([
      "h2 Chapter 1 The Door",
      `p ${sentence}`,
      "h3 the room",
      `p ${sentence}`,
    ]);
  });

  it("keeps the links to the web with their place on the page", async () => {
    const box = { x: 61.2, y: 79.2, width: 122.4, height: 15.84 };
    const { layout } = await extractPdf(
      makePdf([
        {
          texts: lines(["See the page."], 92, 14),
          links: [
            { href: "https://example.com/page", ...box },
            { href: "javascript:alert(1)", ...box },
          ],
        },
        { texts: [] },
      ]),
    );
    expect(layout.pages[0]?.links).toEqual([
      { href: "https://example.com/page", x: 0.1, y: 0.1, w: 0.2, h: 0.02 },
    ]);
    expect(layout.pages[1]).not.toHaveProperty("links");
  });
});

describe("a scanned PDF (#1112)", () => {
  it("keeps its pages and has no words", async () => {
    const scan = await extractPdf(makePdf([{ texts: [] }, { texts: [] }]));
    expect(scan).toMatchObject({ blocks: [], title: null, pageCount: 2, truncated: false });
    expect(scan.layout.pages).toHaveLength(2);
  });
});

describe("the memory a large PDF takes (#1111)", () => {
  it("holds the file once while it is read", async () => {
    // A small PDF with 30 MB of a picture nobody draws in front of its first page.
    const size = 30 * 1024 * 1024;
    const small = makePdf([
      { texts: [{ text: "A page of a heavy file", x: 72, y: 90, size: 12 }] },
    ]);
    const head = new TextEncoder().encode(`%PDF-1.4\n900 0 obj\n<< /Length ${size} >>\nstream\n`);
    const tail = new TextEncoder().encode("\nendstream\nendobj\n");
    const before = head.length + size + tail.length;
    // The places its table names move by what stands in front.
    const moved = new TextDecoder("latin1")
      .decode(small)
      .replace(
        /^(\d{10}) 00000 n/gm,
        (_, at) => `${String(Number(at) + before).padStart(10, "0")} 00000 n`,
      )
      .replace(/startxref\n(\d+)/, (_, at) => `startxref\n${Number(at) + before}`);
    const body = Uint8Array.from(moved, (c) => c.charCodeAt(0));
    const file = new Uint8Array(before + body.length);
    file.set(head);
    file.set(tail, head.length + size);
    file.set(body, before);
    const held = process.memoryUsage().arrayBuffers;
    let peak = held;
    const timer = setInterval(() => {
      peak = Math.max(peak, process.memoryUsage().arrayBuffers);
    }, 1);
    const pdf = await extractPdf(file);
    clearInterval(timer);
    peak = Math.max(peak, process.memoryUsage().arrayBuffers);
    expect(pdf.blocks).toHaveLength(1);
    // The file itself is in `held` already: a copy of it would add its whole size again.
    expect(peak - held).toBeLessThan(size / 2);
  });
});
