/**
 * Which of the files a player offers is used (decision 1895). A page lists them for a browser, which
 * takes the first it can play; a library keeps one address for every device, so it takes the one
 * that plays everywhere and that the speech model can read in pieces.
 */

/** A file a player offers, with the type its `<source>` gives. */
export interface PlayerFile {
  src: string;
  type: string;
}

const ending = (endings: string) => new RegExp(`\\.(?:${endings})(?:[?#]|$)`, "i");

/** An HLS playlist: some browsers play it by themselves, and every one plays a file. */
const isPlaylist = ({ src, type }: PlayerFile) => /mpegurl/i.test(type) || ending("m3u8").test(src);

/** What plays nowhere without a script of the page's (`blob:`, DASH), or not at all (Flash). */
const needsScript = ({ src, type }: PlayerFile) =>
  /^(?:blob|data|about):/i.test(src) ||
  /dash\+xml|x-flv/i.test(type) ||
  ending("mpd|flv").test(src);

/** MP4 with a picture not every device can draw (AV1, VP9, HEVC). */
const NEW_CODEC = /codecs=["']?[^"']*\b(?:av01|vp0?9|hev1|hvc1)/i;
const EVERYWHERE = /^(?:audio|video)\/(?:mpeg|mp3|mp4|x-m4a|x-m4v|m4a|aac|aacp)\b/i;
const OPEN = /^(?:audio|video|application)\/(?:webm|ogg|opus)\b/i;

/** How far down the list of choices a file is; of two that are as good the page's first is taken. */
function place(file: PlayerFile): number {
  const { src, type } = file;
  if (isPlaylist(file)) return 4;
  if (NEW_CODEC.test(type)) return 2;
  if (type ? EVERYWHERE.test(type) : ending("mp3|mp4|m4a|m4v|aac").test(src)) return 0;
  if (type ? OPEN.test(type) : ending("webm|og[gva]|opus").test(src)) return 3;
  // A file nothing is said of, as `/play?id=7`: most are the common kind.
  return 1;
}

/** The address of the file to use, of those a player offers; null when none plays by itself. */
export function bestFile(files: PlayerFile[]): string | null {
  const playable = files.filter((file) => file.src && !needsScript(file));
  const best = Math.min(...playable.map(place));
  return playable.find((file) => place(file) === best)?.src ?? null;
}
