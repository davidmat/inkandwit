/**
 * Writes small, valid PDFs for tests: Helvetica text at known positions, so tests know where each
 * word is drawn. Used by the extractor's tests and the API's.
 */

export interface PdfText {
  text: string;
  /** From the page's left edge, in points. */
  x: number;
  /** Of the baseline, from the page's top edge, in points. */
  y: number;
  size: number;
}

export interface PdfPage {
  width?: number;
  height?: number;
  texts: PdfText[];
}

/** Helvetica's own advance widths, in thousandths of the type size; any other character is 556. */
const WIDTHS: [characters: string, units: number][] = [
  ["'", 191],
  ["ijl", 222],
  ["|", 260],
  [" !,./:;I[\\]ft", 278],
  ["()-`r", 333],
  ["{}", 334],
  ['"', 355],
  ["*", 389],
  ["^", 469],
  ["Jcksvxyz", 500],
  ["+<=>~", 584],
  ["FTZ", 611],
  ["&ABEKPSVXY", 667],
  ["CDHNRUw", 722],
  ["GOQ", 778],
  ["Mm", 833],
  ["%", 889],
  ["W", 944],
  ["@", 1015],
];

/** How wide Helvetica sets a text. */
export function helveticaWidth(text: string, size: number): number {
  let units = 0;
  for (const ch of text)
    units += WIDTHS.find(([characters]) => characters.includes(ch))?.[1] ?? 556;
  return (units / 1000) * size;
}

function escapePdf(text: string): string {
  return text.replace(/[\\()]/g, (c) => `\\${c}`);
}

export function makePdf(
  pages: PdfPage[],
  info: { title?: string; author?: string } = {},
): Uint8Array {
  const objects: string[] = [];
  const add = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  const catalog = add("");
  const pagesId = add("");
  const font = add(
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  );
  // Widths so PDF.js measures runs the way helveticaWidth does.
  const widths: number[] = [];
  for (let c = 32; c <= 126; c++) {
    const ch = String.fromCharCode(c);
    widths.push(Math.round(helveticaWidth(ch, 1000)));
  }
  objects[font - 1] =
    `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /FirstChar 32 /LastChar 126 /Widths [${widths.join(" ")}] >>`;
  const pageIds: number[] = [];
  for (const page of pages) {
    const width = page.width ?? 612;
    const height = page.height ?? 792;
    const stream = page.texts
      .map((t) => `BT /F1 ${t.size} Tf ${t.x} ${height - t.y} Td (${escapePdf(t.text)}) Tj ET`)
      .join("\n");
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    pageIds.push(
      add(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`,
      ),
    );
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  const infoId = add(
    `<< ${info.title ? `/Title (${escapePdf(info.title)})` : ""} ${info.author ? `/Author (${escapePdf(info.author)})` : ""} >>`,
  );
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

/** A two-page paper: a title, two paragraphs (the second wraps with a hyphen) and a page two. */
export function samplePaper(): Uint8Array {
  return makePdf(
    [
      {
        texts: [
          { text: "Queues for Personal Libraries", x: 72, y: 90, size: 20 },
          { text: "Saving should never wait for extraction.", x: 72, y: 130, size: 11 },
          { text: "Each stage runs from a queue and can be re-", x: 72, y: 160, size: 11 },
          { text: "tried without losing what came before.", x: 72, y: 173, size: 11 },
        ],
      },
      {
        texts: [{ text: "Highlights are drawn over the original page.", x: 100, y: 200, size: 12 }],
      },
    ],
    { title: "Queues for Personal Libraries", author: "Ada Example" },
  );
}
