/** The part of a stored file R2 answered for a `Range` request. */
export interface R2Part {
  offset?: number;
  length?: number;
  suffix?: number;
}

/**
 * Where the bytes R2 sent start and how many there are, for `Content-Range`: an offset range, or
 * a suffix (`bytes=-N`, the last N bytes, as PDF.js and media players ask; #264). Null when there
 * is no part to describe, and the whole file is answered.
 */
export function servedRange(
  size: number,
  part: R2Part | null,
): { offset: number; length: number } | null {
  if (!part) return null;
  if (part.suffix !== undefined) {
    const length = Math.min(part.suffix, size);
    return length > 0 ? { offset: size - length, length } : null;
  }
  if (part.offset === undefined) return null;
  const length = part.length ?? size - part.offset;
  return length > 0 ? { offset: part.offset, length } : null;
}
