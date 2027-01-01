/** Draws the pages of a PDF for the page view (`PdfView` in packages/reader). */
import type { PageRenderer } from "@library/reader";

/**
 * The most points a page's picture may have. A browser refuses a larger canvas and shows nothing,
 * so a page that would be larger (a wide one, far enlarged) is drawn a little less sharp.
 */
const MOST_POINTS = 16_000_000;

/** Where PDF.js finds what it asks for by name while it draws (`pdf-plugin.ts`). */
export const pdfFilesAt = (version: string) => `/assets/pdfjs-${version}`;

/** Draws pages with PDF.js, loaded only when a PDF is opened. */
export async function pdfRenderer(data: ArrayBuffer): Promise<PageRenderer> {
  const pdfjs = await import("pdfjs-dist");
  const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  // Whole addresses: the worker asks for some of these itself.
  const files = new URL(pdfFilesAt(pdfjs.version), location.origin).href;
  const task = pdfjs.getDocument({
    data: new Uint8Array(data),
    // The app's policy lets no WebAssembly run, so PDF.js is told to take the decoders written as
    // plain script, from the same folder.
    useWasm: false,
    wasmUrl: `${files}/wasm/`,
    cMapUrl: `${files}/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${files}/standard_fonts/`,
  });
  const pdf = await task.promise;
  const render: PageRenderer = async (index, canvas, width) => {
    const page = await pdf.getPage(index + 1);
    const base = page.getViewport({ scale: 1 });
    const full = (width / base.width) * (window.devicePixelRatio || 1);
    const points = base.width * base.height * full * full;
    const viewport = page.getViewport({
      scale: full * Math.min(1, Math.sqrt(MOST_POINTS / points)),
    });
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    await page.render({ canvas, viewport }).promise;
    // A picture PDF.js could not read is left out of the page without an error.
    for (const [, drawn] of page.objs as unknown as Iterable<[string, unknown]>)
      if (drawn === null) return "partly";
    return "whole";
  };
  // The parsed document and its worker go when the reader closes, not with the tab (#275).
  render.destroy = () => void task.destroy().catch(() => {});
  return render;
}
