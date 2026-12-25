/**
 * Where a member stopped in the videos and recordings of an item's body (docs/mixed-media.md,
 * step 3; decision 1055). Without zod, so the reader and the outbox can use it.
 */

/** A video or a recording in a body keeps its place from this length on, in seconds. */
export const LONG_MEDIA_SECONDS = 600;

/** Places one item holds; the one set longest ago goes first. */
export const MAX_MEDIA_PLACES = 20;

/** The block's address, and the second its player starts at. */
export interface MediaPlace {
  src: string;
  at: number;
  /** When it was noted, by the API's clock: a place sent late does not undo a later one. */
  setAt?: number | undefined;
}

/**
 * The places with this one set last: the newest stands at the end. What was played to its end
 * starts over: it is kept at the start with the time that was noted, so an older place that comes
 * late does not undo it, and without a time there is nothing to keep.
 */
export function withPlace(places: MediaPlace[], { src, at, setAt }: MediaPlace): MediaPlace[] {
  const others = places.filter((place) => place.src !== src);
  return at > 0 || setAt !== undefined
    ? [...others, { src, at, ...(setAt === undefined ? {} : { setAt }) }].slice(-MAX_MEDIA_PLACES)
    : others;
}
