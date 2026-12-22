/**
 * The videos and recordings in an item's body, and the transcripts they carry (docs/mixed-media.md,
 * step 2; decisions 1049 and 1050). Blocks in and blocks out: nothing here reads or stores.
 */
import type { AudioBlock, Block, VideoBlock } from "@library/schema";
import { platformVideo } from "@library/schema/urls";

export type MediaBlock = VideoBlock | AudioBlock;

const isMedia = (block: Block): block is MediaBlock =>
  block.type === "video" || block.type === "audio";

/** Every video and recording of a body in order, those in lists and quotes too. */
export function mediaOf(blocks: Block[]): MediaBlock[] {
  return blocks.flatMap((block): MediaBlock[] => {
    if (isMedia(block)) return [block];
    if (block.type === "quote") return mediaOf(block.blocks);
    return block.type === "list" ? block.items.flatMap(mediaOf) : [];
  });
}

/** The blocks with `change` applied to every video and recording. */
function mapMedia(blocks: Block[], change: (block: MediaBlock) => MediaBlock): Block[] {
  return blocks.map((block): Block => {
    if (isMedia(block)) return change(block);
    if (block.type === "quote") return { ...block, blocks: mapMedia(block.blocks, change) };
    if (block.type === "list")
      return { ...block, items: block.items.map((item) => mapMedia(item, change)) };
    return block;
  });
}

/** The blocks with this transcript in every video or recording at this address. */
export function withTranscript(blocks: Block[], src: string, transcript: Block[]): Block[] {
  return mapMedia(blocks, (block) => (block.src === src ? { ...block, transcript } : block));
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
  return mapMedia(blocks, (block) => {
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
