/** Draws the pages of a PDF for the page view (`PdfView` in packages/reader). */
import type { PageRenderer } from "@library/reader";

/** Draws pages with PDF.js, loaded only when a PDF is opened. */
export async function pdfRenderer(data: ArrayBuffer): Promise<PageRenderer> {
  const pdfjs = await import("pdfjs-dist");
  const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdfjs.getDocument({ data: new Uint8Array(data) });
  const pdf = await task.promise;
  const render: PageRenderer = async (index, canvas, width) => {
    const page = await pdf.getPage(index + 1);
    const base = page.getViewport({ scale: 1 });
    const ratio = window.devicePixelRatio || 1;
    const viewport = page.getViewport({ scale: (width / base.width) * ratio });
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    await page.render({ canvas, viewport }).promise;
  };
  // The parsed document and its worker go when the reader closes, not with the tab (#275).
  render.destroy = () => void task.destroy().catch(() => {});
  return render;
}
