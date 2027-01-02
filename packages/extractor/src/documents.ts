/** Extraction of uploaded documents and media pages, for the API Worker (src/documents.d.ts). */
export {
  EPUB_EXTRACTOR,
  EPUB_IMAGE_PREFIX,
  type EpubExtraction,
  type EpubImage,
  extractEpub,
} from "./epub";
export { type FileFault, UnreadableFile } from "./file-faults";
export { type CaptionTrack, findMedia, type PageMedia, type YouTubeState } from "./media";
export { extractPdf, PDF_EXTRACTOR, type PdfExtraction } from "./pdf";
