/**
 * Types for `@library/extractor/documents`, declared without DOM types like src/server.d.ts. The
 * implementation is src/documents.ts; src/server-check.ts proves these declarations match it.
 */
import type { Block, PdfLayout } from "@library/schema";

export interface PdfExtraction {
  blocks: Block[];
  layout: PdfLayout;
  title: string | null;
  author: string | null;
  language: string | null;
  /** The file's own page count; more than `layout.pages` when a limit cut the rest off. */
  pageCount: number;
  /** Whether a limit left pages out. */
  truncated: boolean;
}

export interface EpubImage {
  name: string;
  mediaType: string;
  data: Uint8Array;
}

export interface EpubExtraction {
  blocks: Block[];
  images: EpubImage[];
  /** Chapters over the chapter limit, left out of the text (#251). */
  chaptersLeftOut: number;
  /** Images the book shows that were left out at the limits (their captions stay) (#251). */
  imagesLeftOut: number;
  title: string | null;
  author: string | null;
  language: string | null;
}

export interface CaptionTrack {
  url: string;
  language: string | null;
  automatic: boolean;
  format: "vtt" | "youtube";
}

export interface PageMedia {
  kind: "audio" | "video" | null;
  audio: string | null;
  video: string | null;
  captions: CaptionTrack[];
  youtube: YouTubeState | null;
}

export interface YouTubeState {
  seconds: number | null;
  away: "live" | "private" | "gone" | null;
}

export declare const PDF_EXTRACTOR: { readonly name: "pdf"; readonly version: "1" };
export declare const EPUB_EXTRACTOR: { readonly name: "epub"; readonly version: "2" };
export declare const EPUB_IMAGE_PREFIX = "epub-image:";
export declare function extractPdf(data: Uint8Array): Promise<PdfExtraction>;
export declare function extractEpub(data: Uint8Array): EpubExtraction;
export declare function findMedia(html: string, url: string): PageMedia;
