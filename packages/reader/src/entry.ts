/**
 * What an entry of Feeds attaches: which files get a player above its text, and the text
 * without the players that stand there. The web app and the iPhone app show entries the same way.
 */
import type { Block, Enclosure } from "@library/schema";
import { enclosureKind } from "@library/schema/enclosures";
import { youtubeVideoId } from "@library/schema/urls";

export { enclosureKind };

export function youtubeId(url: string): string | null {
  try {
    return youtubeVideoId(new URL(url));
  } catch {
    return null;
  }
}

/** The enclosures that get a player above the text: three at most. */
export function playable(enclosures: Enclosure[]): Enclosure[] {
  return enclosures.filter((e) => /^(?:audio|video)$/.test(enclosureKind(e))).slice(0, 3);
}

/** The files to open: what has a player, and a picture, is none. */
export function attachedFiles(enclosures: Enclosure[]): Enclosure[] {
  return enclosures.filter((e) => enclosureKind(e) === "file");
}

/**
 * The attached picture that leads an entry: the first, when nothing else is there to see. A
 * magazine's picture, a comic's strip or a post's photo is often in the enclosure alone.
 */
export function leadPicture(
  blocks: Block[],
  enclosures: Enclosure[],
  entryUrl: string | null,
): string | null {
  const shown = (entryUrl && youtubeId(entryUrl)) || playable(enclosures).length > 0;
  if (shown || holdsPicture(blocks)) return null;
  return enclosures.find((e) => enclosureKind(e) === "image")?.url ?? null;
}

function holdsPicture(blocks: Block[]): boolean {
  return blocks.some(
    (block) =>
      block.type === "image" ||
      (block.type === "quote" && holdsPicture(block.blocks)) ||
      (block.type === "list" && block.items.some(holdsPicture)),
  );
}

/**
 * The enclosures an entry shows: the player of a YouTube entry already shows the video that its
 * feed also names as an enclosure.
 */
export function shownEnclosures(enclosures: Enclosure[], entryUrl: string | null): Enclosure[] {
  if (!entryUrl || !youtubeId(entryUrl)) return enclosures;
  return enclosures.filter(
    (e) => !/^https?:\/\/(?:[\w-]+\.)?(?:youtube\.com|youtu\.be)\//.test(e.url),
  );
}

/**
 * The entry's text without the players that stand above it: a podcast's feed often carries its
 * episode twice, as an enclosure and as a player in the text, and a video's entry its own video.
 */
export function withoutShown(
  blocks: Block[],
  enclosures: Enclosure[],
  entryUrl: string | null,
): Block[] {
  // Without the query, which sites add to count plays.
  const file = (url: string) => url.replace(/[?#].*$/, "");
  const shown = new Set(playable(enclosures).map((e) => file(e.url)));
  const video = entryUrl ? youtubeId(entryUrl) : null;
  return blocks.filter(
    (block) =>
      !(block.type === "audio" || block.type === "video") ||
      !(shown.has(file(block.src)) || (video !== null && youtubeId(block.src) === video)),
  );
}

/** What an entry's text is drawn from: the picture that leads it, then its blocks. */
export function entryText(
  blocks: Block[],
  enclosures: Enclosure[],
  entryUrl: string | null,
): Block[] {
  const lead = leadPicture(blocks, enclosures, entryUrl);
  return [
    ...(lead ? [{ type: "image" as const, src: lead, alt: "" }] : []),
    ...withoutShown(blocks, enclosures, entryUrl),
  ];
}

export function fileName(url: string): string {
  try {
    const path = new URL(url).pathname;
    return decodeURIComponent(path.slice(path.lastIndexOf("/") + 1)) || url;
  } catch {
    return url;
  }
}
