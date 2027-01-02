/** Draws the pages of a PDF for the page view (`PdfView` in packages/reader). */
import type { PageRenderer } from "@library/reader";
import type { PdfLayout } from "@library/schema";
import type { PDFDataRangeTransport } from "pdfjs-dist";
import type { Api } from "./api";
import type { OpenFile } from "./api/reader";
import { FILE_LIMIT } from "./offline-rules";

/**
 * The most points a page's picture may have. A browser refuses a larger canvas and shows nothing,
 * so a page that would be larger (a wide one, far enlarged) is drawn a little less sharp.
 */
const MOST_POINTS = 16_000_000;

/** Where PDF.js finds what it asks for by name while it draws (`pdf-plugin.ts`). */
export const pdfFilesAt = (version: string) => `/assets/pdfjs-${version}`;

/** How much PDF.js asks for at a time. */
const PART_BYTES = 2 ** 18;
/** How often a part that did not come is asked for before a page says so. */
const TRIES = 3;
/**
 * How many parts a file read by its parts may ask for before it opens. One that needs more has its
 * pages in one flat list, which PDF.js reads to its end, a part at a time: all of it then comes in
 * beside the parts, until it is open.
 */
const PARTS_TO_OPEN = 8;

/**
 * Hands PDF.js a file while it comes in (decision 1886): what has come from the beginning, and the
 * parts a page needs that have not. A file the device would not keep is read by its parts alone,
 * so that a long one is not all downloaded, or held, for the pages that are looked at.
 */
export function transportOf(
  Transport: typeof PDFDataRangeTransport,
  { stream, part }: OpenFile,
  size: number,
  inParts: boolean,
) {
  const reader = stream.getReader();
  const transport = new Transport(size, null);
  let isClosed = false;
  /** Parts that did not come. PDF.js asks for a part once, so they are kept here to ask again. */
  const missed: [number, number][] = [];
  const waiting = new Set<(error: Error) => void>();
  /** Parts asked for that have not come: where each begins and ends. */
  const due = new Map<number, number>();
  const hand = (begin: number, bytes: Uint8Array) => {
    if (due.delete(begin) && !isClosed) transport.onDataRange(begin, bytes);
  };
  let isOpen = !inParts;
  let asked = 0;
  /** The file from its beginning, once it comes in beside its parts, and how much of it came. */
  let whole: Uint8Array | null = null;
  let came = 0;
  const handFromWhole = () => {
    for (const [begin, end] of [...due])
      if (whole && end <= came) hand(begin, whole.slice(begin, end));
  };
  const bringWhole = async () => {
    whole = new Uint8Array(size);
    for (;;) {
      const { done, value } = await reader.read();
      if (done || isOpen || isClosed) return;
      whole.set(value, came);
      came += value.length;
      handFromWhole();
    }
  };
  const get = async (begin: number, end: number) => {
    due.set(begin, end);
    if (!isOpen && ++asked > PARTS_TO_OPEN && !whole) void bringWhole().catch(() => {});
    handFromWhole();
    for (let left = TRIES; left > 0 && !isClosed && due.has(begin); left--)
      try {
        hand(begin, await part(begin, end));
      } catch {}
    if (isClosed || !due.delete(begin)) return;
    missed.push([begin, end]);
    for (const fail of waiting) fail(new Error("A part of the file did not come."));
  };
  transport.requestDataRange = (begin, end) => void get(begin, end);
  transport.abort = () => {
    isClosed = true;
    void reader.cancel().catch(() => {});
  };
  const pump = async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (isClosed) return;
      if (done) return transport.onDataProgressiveDone();
      transport.onDataProgressiveRead(value);
    }
  };
  // Cut off, the rest is asked for in parts.
  if (!inParts) void pump().catch(() => {});
  return {
    transport,
    /** The file is open: one read by its parts needs no more than those from here on. */
    opened() {
      if (isOpen) return;
      isOpen = true;
      whole = null;
      void reader.cancel().catch(() => {});
    },
    /** What needs the file: it fails when a part of it does not come, and asks for those again. */
    needing<T>(work: Promise<T>): Promise<T> {
      for (const [begin, end] of missed.splice(0)) void get(begin, end);
      return new Promise<T>((resolve, reject) => {
        waiting.add(reject);
        work.then(resolve, reject).finally(() => waiting.delete(reject));
      });
    },
  };
}

/** Draws pages with PDF.js, loaded only when a PDF is opened. */
export async function pdfRenderer(file: OpenFile): Promise<PageRenderer> {
  const pdfjs = await import("pdfjs-dist");
  const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  // Whole addresses: the worker asks for some of these itself.
  const files = new URL(pdfFilesAt(pdfjs.version), location.origin).href;
  const inParts = file.size !== null && file.size > FILE_LIMIT;
  const coming =
    file.size === null ? null : transportOf(pdfjs.PDFDataRangeTransport, file, file.size, inParts);
  const needing = <T>(work: Promise<T>) => coming?.needing(work) ?? work;
  const task = pdfjs.getDocument({
    ...(coming
      ? { range: coming.transport, disableStream: inParts, disableAutoFetch: inParts }
      : { data: new Uint8Array(await new Response(file.stream).arrayBuffer()) }),
    rangeChunkSize: PART_BYTES,
    // The app's policy lets no WebAssembly run, so PDF.js is told to take the decoders written as
    // plain script, from the same folder.
    useWasm: false,
    wasmUrl: `${files}/wasm/`,
    cMapUrl: `${files}/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${files}/standard_fonts/`,
  });
  const pdf = await needing(task.promise).catch((error) => {
    void task.destroy().catch(() => {});
    throw error;
  });
  coming?.opened();
  const render: PageRenderer = async (index, canvas, width) => {
    const page = await needing(pdf.getPage(index + 1));
    const base = page.getViewport({ scale: 1 });
    const full = (width / base.width) * (window.devicePixelRatio || 1);
    const points = base.width * base.height * full * full;
    const viewport = page.getViewport({
      scale: full * Math.min(1, Math.sqrt(MOST_POINTS / points)),
    });
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    await needing(page.render({ canvas, viewport }).promise);
    // A picture PDF.js could not read is left out of the page without an error.
    for (const [, drawn] of page.objs as unknown as Iterable<[string, unknown]>)
      if (drawn === null) return "partly";
    return "whole";
  };
  // The parsed document and its worker go when the reader closes, not with the tab (#275).
  render.destroy = () => void task.destroy().catch(() => {});
  return render;
}

/** Opens a file for its pages to be drawn. */
export type PdfOpener = (file: OpenFile) => Promise<PageRenderer>;

/** Where the words of a PDF are on its pages, and what draws the pages. */
export async function pagesOf(
  api: Pick<Api, "layout" | "openFile">,
  itemId: string,
  open: PdfOpener,
): Promise<[PdfLayout, PageRenderer]> {
  const opened = api.openFile(itemId).then(open);
  try {
    return await Promise.all([api.layout(itemId), opened]);
  } catch (error) {
    // One came without the other: what was opened is let go of.
    void opened.then(
      (render) => render.destroy?.(),
      () => {},
    );
    throw error;
  }
}
