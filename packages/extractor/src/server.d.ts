/**
 * Types for `@library/extractor/server`: the extraction entry point for the API Worker, declared
 * without DOM types (the Workers runtime types define their own, incompatible Element). The
 * implementation is src/index.ts; src/server-check.ts proves these declarations match it.
 */
export * from "./types";

import type { Block } from "@library/schema";
import type { ExtractInput, Extraction } from "./types";

export declare function extract(input: ExtractInput): Promise<Extraction>;
/** The page as the repair stage sends it to the model (used by the model test bench). */
export declare function repairInput(html: string): string;
/** Characters of a page the repair model is given at most; a longer page is not repaired. */
export declare const REPAIR_INPUT_LIMIT: number;
/** The bot-protection vendor whose wall (captcha, interstitial) this page is, or null. */
export declare function botWall(html: string): string | null;
/** The same for the text an extractor found on a page. */
export declare function blockedText(text: string): string | null;
/** The text a page shows, read in one pass over it whatever it holds. */
export declare function visibleText(html: string): string;
/** Whether a page says little enough to be a site's refusal and not an article. */
export declare function isShortPage(html: string): boolean;
export declare const DEFUDDLE_VERSION: string;
export declare const READABILITY_VERSION: string;
/** An entry's feed HTML as canonical blocks (Feeds, decision 431). */
export declare function feedBlocks(html: string, baseUrl: string): Block[];
/** Sites whose frames in a page are kept as a card with a name and a link (decision 1043). */
export declare const EMBED_HOSTS: readonly string[];
/**
 * The blocks with drawings of no more than `length` characters together, in reading order; one
 * that is left out leaves its caption (decision 1063).
 */
export declare function withRoomForDrawings(blocks: Block[], length?: number): Block[];
/** Words in a list of blocks. */
export declare function blockWords(blocks: Block[]): number;
/**
 * Blocks as Markdown to read. Links keep their text and lose their address, and pictures and
 * players leave their caption, unless `links` and `media` ask for them (the export does).
 */
export declare function blocksToMarkdown(
  blocks: Block[],
  options?: { links?: boolean; media?: boolean },
): string;
/** Markdown as canonical blocks; its addresses are read against `baseUrl` when it is given. */
export declare function markdownToBlocks(markdown: string, baseUrl?: string): Block[];
export declare const EXTRACTOR_VERSION: string;

/** A run of an X post's text; `href` when it is a link (decision 116). */
export interface XRun {
  text: string;
  href?: string;
}
export interface XMedia {
  kind: "image" | "video";
  /** The image, or the video's poster frame. */
  src: string;
  alt: string;
  /** The video's file, its length in seconds, and whether it is a silent repeating clip. */
  file?: string;
  duration?: number;
  loop?: boolean;
  /** Its size in pixels, as the X API gives it. */
  width?: number;
  height?: number;
  /** Set on a video the X API was asked the file of (decision 1058). */
  asked?: 1;
}
/** An X Article: title, cover and body as cleaned HTML. */
export interface XArticle {
  title: string | null;
  cover: string | null;
  html: string;
  /** How the X API reader laid the Article out; 3 since its videos play (decision 1044). */
  layout?: number;
}
/** One X post as the extension reads it and the X API reader makes it (decision 666). */
export interface XPostData {
  id: string;
  url: string;
  handle: string;
  name: string | null;
  time: string | null;
  text: XRun[][];
  media: XMedia[];
  card: { url: string; title: string | null } | null;
  article?: XArticle | null;
  /** A poll, with its votes as they were when the post was read. */
  poll?: { options: { label: string; votes: number }[]; open: boolean } | null;
  quoted: XPostAlone | null;
  /** The post of somebody else that this one answers. */
  answers?: XPostAlone | null;
  /** What is known to be missing from the thread around this post. */
  missing?: "before" | "after" | "unknown";
}
/** A post shown inside another: what it quotes or answers itself is left out. */
export type XPostAlone = Omit<XPostData, "quoted" | "answers" | "missing">;
/** The capture document for an X thread: readable HTML with the posts as JSON. */
export declare function renderXCapture(thread: XPostData[], url: string): string;
/** A post's title: who, where, and how it begins. */
export declare function postTitle(name: string, place: string, text: string): string;
/** A picture's or a video's size as attributes of its element. */
export declare function xSize(of: { width?: number; height?: number }): string;
/** A video's file as the element the extractor turns into a `video` block. */
export declare function xVideoHtml(video: {
  file: string;
  src: string;
  duration?: number;
  loop?: boolean;
  width?: number;
  height?: number;
}): string;
