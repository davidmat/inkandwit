/**
 * The videos, recordings and pictures in an item's body, and the transcripts and descriptions they
 * carry (docs/mixed-media.md, steps 2 and 5; decisions 1049, 1050, 1064 and 1065). Blocks in and
 * blocks out: nothing here reads or stores.
 */
import { inlinesText } from "@library/reader/text";
import type { AudioBlock, Block, ImageBlock, VideoBlock } from "@library/schema";
import { platformVideo } from "@library/schema/urls";

export type MediaBlock = VideoBlock | AudioBlock;

const isMedia = (block: Block): block is MediaBlock =>
  block.type === "video" || block.type === "audio";

const isPicture = (block: Block): block is ImageBlock => block.type === "image";

/** Every block of a kind in order, those in lists and quotes too. */
function blocksOf<T extends Block>(blocks: Block[], is: (block: Block) => block is T): T[] {
  return blocks.flatMap((block): T[] => {
    if (is(block)) return [block];
    if (block.type === "quote") return blocksOf(block.blocks, is);
    return block.type === "list" ? block.items.flatMap((item) => blocksOf(item, is)) : [];
  });
}

/** The blocks with `change` applied to every block of a kind. */
function mapBlocks<T extends Block>(
  blocks: Block[],
  is: (block: Block) => block is T,
  change: (block: T) => T,
): Block[] {
  return blocks.map((block): Block => {
    if (is(block)) return change(block);
    if (block.type === "quote") return { ...block, blocks: mapBlocks(block.blocks, is, change) };
    if (block.type === "list")
      return { ...block, items: block.items.map((item) => mapBlocks(item, is, change)) };
    return block;
  });
}

/** Every video and recording of a body in order. */
export const mediaOf = (blocks: Block[]): MediaBlock[] => blocksOf(blocks, isMedia);

/** Every picture of a body in order. */
export const picturesOf = (blocks: Block[]): ImageBlock[] => blocksOf(blocks, isPicture);

/** The blocks with this transcript in every video or recording at this address. */
export function withTranscript(blocks: Block[], src: string, transcript: Block[]): Block[] {
  return mapBlocks(blocks, isMedia, (block) =>
    block.src === src ? { ...block, transcript } : block,
  );
}

/**
 * New content with the transcripts the content before it had: a video or a recording at the same
 * address keeps what was said in it, whoever writes the content again (a page saved again, an X
 * Article read again, the item's own transcript).
 */
export function keepTranscripts(blocks: Block[], before: Block[]): Block[] {
  const kept = new Map(
    mediaOf(before).flatMap(({ src, transcript }) =>
      transcript?.length ? [[src, transcript] as const] : [],
    ),
  );
  if (!kept.size) return blocks;
  return mapBlocks(blocks, isMedia, (block) => {
    const transcript = block.transcript ?? kept.get(block.src);
    return transcript ? { ...block, transcript } : block;
  });
}

/** An HLS playlist names pieces of a file: there is no one file to fetch and listen to. */
const PLAYLIST = /\.m3u8(?:[?#]|$)/i;

/**
 * Whether a transcript of this block can be made. The page's own captions need no model, so they
 * are read for an item marked "do not process" too. A silent clip says nothing, and Vimeo gives
 * neither its file nor its captions.
 */
export function canHaveTranscript(block: MediaBlock, doNotProcess: boolean): boolean {
  if (block.type === "video" && block.loop) return false;
  if (block.captions?.length) return true;
  if (doNotProcess || PLAYLIST.test(block.src)) return false;
  return platformVideo(block.src)?.platform !== "vimeo";
}

/** The blocks with this description in every picture at this address. */
export function withDescription(blocks: Block[], src: string, description: string): Block[] {
  return mapBlocks(blocks, isPicture, (block) =>
    block.src === src ? { ...block, description } : block,
  );
}

/** New content with the descriptions its pictures had before, as `keepTranscripts` does. */
export function keepDescriptions(blocks: Block[], before: Block[]): Block[] {
  const kept = new Map(
    picturesOf(before).flatMap(({ src, description }) =>
      description ? [[src, description] as const] : [],
    ),
  );
  if (!kept.size) return blocks;
  return mapBlocks(blocks, isPicture, (block) => {
    const description = block.description ?? kept.get(block.src);
    return description ? { ...block, description } : block;
  });
}

/** An alt text this long is a description of the picture, by its author. */
export const DESCRIBED_BY_ALT = 80;
/** How the address of a drawing kept from the page starts (the extractor's `drawing.ts`). */
const DRAWING = "data:image/svg+xml;base64,";

/** The markup of a drawing kept from the page; null for any other picture. */
export function drawingMarkup(src: string): string | null {
  if (!src.startsWith(DRAWING)) return null;
  try {
    const bytes = Uint8Array.from(atob(src.slice(DRAWING.length)), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/**
 * A caption the extractor wrote, not the page's author: it links the still of a video to the video
 * (`sites/youtube.ts`, `sites/x.ts`), and says nothing about the picture.
 */
function isPosterCaption(block: ImageBlock): boolean {
  const [run, ...more] = block.caption ?? [];
  if (!run || more.length || "math" in run || !run.href) return false;
  return run.text === "Watch on YouTube" || run.text === "Video";
}

/**
 * Whether a picture is worth a description (decision 1064): a figure, which has a caption or is a
 * drawing kept from the page, that its author has not described.
 */
export function isFigure(block: ImageBlock): boolean {
  if (block.alt.trim().length >= DESCRIBED_BY_ALT) return false;
  if (block.src.startsWith("data:")) return drawingMarkup(block.src) !== null;
  return !!inlinesText(block.caption ?? []).trim() && !isPosterCaption(block);
}
