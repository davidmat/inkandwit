/**
 * What a saved page plays: its recording or video file, its captions, and what YouTube says of a
 * video. It is found once in the saved page and kept beside it, because an open item's page asks
 * every few seconds while a transcript is made, and a page can take half a second to read
 * (decision 1896).
 */
import { findMedia, type PageMedia } from "@library/extractor/documents";
import type { Block, Item, MediaPlayer } from "@library/schema";
import { platformVideo, platformVideoPage } from "@library/schema/urls";
import type { SnapshotRecord } from "./library";
import { isMediaType, pageTranscript, youtubeUrl } from "./media";

/** Raised when `findMedia` finds something else in the same page, so kept answers are made again. */
const FOUND_BY = 1;

const playsKey = (userId: string, itemId: string) =>
  `renditions/${userId}/${itemId}/page-media.json`;

interface Kept {
  snapshot: string;
  by: number;
  media: PageMedia;
}

/**
 * What the page of an item plays; null for an item that is no page. `page` saves reading it: the
 * extract stage has it for every page, and only what a video or a recording plays is kept then.
 * Its files are read against the address the page was read at (decision 1871).
 */
export async function pageMedia(
  bucket: R2Bucket,
  userId: string,
  item: Pick<Item, "id" | "url" | "type">,
  snapshot: SnapshotRecord,
  page?: { html: string; address: string },
): Promise<PageMedia | null> {
  if (!snapshot.contentType.startsWith("text/html")) return null;
  const key = playsKey(userId, item.id);
  const given = page !== undefined;
  if (!page) {
    const kept = await (await bucket.get(key))?.json<Kept>();
    if (kept && kept.snapshot === snapshot.id && kept.by === FOUND_BY) return kept.media;
    const object = await bucket.get(snapshot.key);
    if (!object) return null;
    page = { html: await object.text(), address: object.customMetadata?.address ?? item.url };
  }
  const media = findMedia(page.html, page.address);
  if (given && !media.kind && item.type !== "video" && item.type !== "audio") return media;
  await bucket.put(
    key,
    JSON.stringify({ snapshot: snapshot.id, by: FOUND_BY, media } satisfies Kept),
    { httpMetadata: { contentType: "application/json" } },
  );
  return media;
}

/** An HLS playlist names pieces of a file: there is no one file to fetch and listen to. */
const PLAYLIST = /\.m3u8(?:[?#]|$)/i;

/** The file of a page to listen to: its recording, else its video. */
export function heardFile(media: PageMedia | null): string | null {
  return [media?.audio, media?.video].find((file) => file && !PLAYLIST.test(file)) ?? null;
}

/**
 * Whether anything can give an item a transcript: YouTube's video, a file, the page's captions, or
 * its own text. Where nothing can, none is tried and none is offered (decision 1894).
 */
export function canBeHeard(
  item: Pick<Item, "url">,
  snapshot: SnapshotRecord,
  media: PageMedia | null,
  blocks: Block[] = [],
): boolean {
  return (
    youtubeUrl(item) !== null ||
    isMediaType(snapshot.contentType) ||
    !!media?.captions.length ||
    heardFile(media) !== null ||
    pageTranscript(blocks)
  );
}

/** The player of a video on Vimeo, which gives neither its file nor its sound. */
export function vimeoPlayer(url: string): MediaPlayer | null {
  const video = platformVideo(url);
  return video?.platform === "vimeo" ? { kind: "vimeo", src: platformVideoPage(video) } : null;
}

const base = (language: string) => language.toLowerCase().split(/[-_]/)[0];

/**
 * Captions in the order they are worth reading (decision 1890): those in the language that is
 * spoken first, and of one language what a person wrote before what a machine heard. The language
 * spoken is the one of the automatic captions, which a platform makes in no other; else the item's.
 */
export function captionsInOrder<T extends { language?: string | null; automatic?: boolean }>(
  tracks: readonly T[],
  itemLanguage: string | null,
): T[] {
  const spoken =
    tracks.find((track) => track.automatic && track.language)?.language ?? itemLanguage;
  const place = ({ language, automatic }: T) =>
    (spoken && language && base(language) === base(spoken) ? 0 : 2) + (automatic ? 1 : 0);
  return [...tracks].sort((a, b) => place(a) - place(b));
}
