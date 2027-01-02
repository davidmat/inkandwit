/**
 * What a file that a feed's entry attaches is: one answer for the rule that classes an entry, the
 * reader that draws it and the save that makes an episode of it (issue #1163).
 */
export type EnclosureKind = "audio" | "video" | "image" | "file";

const ENDINGS: [EnclosureKind, RegExp][] = [
  ["audio", /\.(?:mp3|m4a|m4b|aac|oga|ogg|opus|wav|flac)$/i],
  ["video", /\.(?:mp4|m4v|webm|mov|ogv|m3u8)$/i],
  ["image", /\.(?:jpe?g|png|webp|gif|avif)$/i],
];

/**
 * By its type; a type that says nothing of what is inside ("application/octet-stream") and one
 * that is missing leave it to the file's name.
 */
export function enclosureKind(enclosure: { url: string; type: string | null }): EnclosureKind {
  const type = (enclosure.type ?? "").trim().toLowerCase();
  const said = /^(audio|video|image)(?:\/|$)/.exec(type)?.[1];
  if (said) return said as EnclosureKind;
  if (
    type &&
    !/^(?:application\/(?:octet-stream|force-download|ogg)|binary\/.*|\*\/\*)$/.test(type)
  )
    return "file";
  const path = enclosure.url.replace(/[?#].*$/, "");
  return ENDINGS.find(([, ending]) => ending.test(path))?.[0] ?? "file";
}
