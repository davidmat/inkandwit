/**
 * What an entry of Periodicals attaches: which files get a player above its text, and the text
 * without the players that stand there. The web app and the iPhone app show entries the same way.
 */
import type { Block, Enclosure } from "@library/schema";
import { youtubeVideoId } from "@library/schema/urls";

export function youtubeId(url: string): string | null {
  try {
    return youtubeVideoId(new URL(url));
  } catch {
    return null;
  }
}

/** Audio and video files get a player; anything else is a link. */
export function enclosureKind(enclosure: Enclosure): "audio" | "video" | "file" {
  const type = enclosure.type ?? "";
  if (type.startsWith("audio/")) return "audio";
  if (type.startsWith("video/")) return "video";
  if (/\.(mp3|m4a|ogg|opus|aac|wav)(\?|$)/i.test(enclosure.url)) return "audio";
  if (/\.(mp4|m4v|webm|mov)(\?|$)/i.test(enclosure.url)) return "video";
  return "file";
}

/** The enclosures that get a player above the text: three at most. */
export function playable(enclosures: Enclosure[]): Enclosure[] {
  return enclosures.filter((e) => enclosureKind(e) !== "file").slice(0, 3);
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

export function fileName(url: string): string {
  try {
    const path = new URL(url).pathname;
    return decodeURIComponent(path.slice(path.lastIndexOf("/") + 1)) || url;
  } catch {
    return url;
  }
}
