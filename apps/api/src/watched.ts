/**
 * The transcript of a whole YouTube video from the video model (decision 1897). The model's answer
 * has a limit, and a talk of some hours does not fit in one: a long video is watched in stretches,
 * and each is kept when it is done, so that another try, or making a broken transcript again, asks
 * only for what is missing. What a call takes goes by what is said in it: an hour took seven minutes
 * on staging, where a call may take eight (#1271). Each call is given the sound of the whole video
 * (decision 1988), so more and shorter stretches would cost more.
 */
import { type Cue, type Models, watchTranscript, within } from "@library/ai";

/** A video up to this long is watched in one go. */
const ONE_GO = 30 * 60;
/** Seconds of a stretch of a longer one, and of one whose answer broke and is asked for again. */
const STRETCH = 30 * 60;
const SHORTER = 10 * 60;
/**
 * A run begins no new stretch after this long. With one call at its deadline on top it still ends
 * before the queue ends it (15 minutes) and before its lease runs out (`STAGE_LEASE_MS`).
 */
export const WATCH_FOR_MS = 5 * 60_000;

/** The run's time is up with stretches still to watch: the stage goes on in a new message. */
export class MoreToWatch extends Error {
  constructor() {
    super("the rest of the video is watched in another run");
  }
}

interface Stretch {
  start: number;
  /** Null for the whole of a video whose page does not say how long it is. */
  end: number | null;
  /** What was heard; missing until it is watched. */
  heard?: { cues: Cue[]; language: string | null; partial: boolean };
}

/** A stretch cut into equal ones of at most `most` seconds. */
function cut({ start, end }: Stretch, most: number): Stretch[] {
  if (end === null) return [{ start, end }];
  const pieces = Math.max(1, Math.ceil((end - start) / most));
  const each = Math.ceil((end - start) / pieces);
  return Array.from({ length: pieces }, (_, i) => ({
    start: start + i * each,
    end: Math.min(end, start + (i + 1) * each),
  }));
}

/** What to watch first, or next: what an earlier run heard whole stays. */
export function stretches(seconds: number | null, before: Stretch[] | null): Stretch[] {
  if (!before) {
    const whole = { start: 0, end: seconds };
    return seconds !== null && seconds > ONE_GO ? cut(whole, STRETCH) : [whole];
  }
  // Every one was watched, so the transcript is made again: what broke is asked for in shorter
  // stretches, where an answer that reached its limit finds room.
  if (before.every((stretch) => stretch.heard))
    return before.flatMap((stretch) => {
      if (!stretch.heard?.partial) return [stretch];
      return cut({ start: stretch.start, end: stretch.end ?? seconds }, SHORTER);
    });
  // One that waits since a stretch could be longer is cut to what one may be now.
  return before.flatMap((stretch) => (stretch.heard ? [stretch] : cut(stretch, STRETCH)));
}

export async function watchWhole(
  bucket: R2Bucket,
  key: string,
  models: Models,
  url: string,
  seconds: number | null,
  /** Watches a stretch once for everybody, where the item may share it (decision 999). */
  once: <T>(input: string[], work: () => Promise<T>, whole: (result: T) => boolean) => Promise<T>,
): Promise<{ cues: Cue[]; language: string | null; partial: boolean }> {
  const all = stretches(seconds, (await (await bucket.get(key))?.json<Stretch[]>()) ?? null);
  const began = Date.now();
  let watched = false;
  for (const stretch of all) {
    if (stretch.heard) continue;
    // Never before one was watched, so each run brings the video on.
    if (watched && Date.now() - began >= WATCH_FOR_MS) throw new MoreToWatch();
    const { start, end } = stretch;
    const clip =
      end !== null && all.length > 1 ? { start, end, of: all.at(-1)?.end ?? end } : undefined;
    stretch.heard = await once(
      clip ? ["watch", `${start}-${end}`, "told 2"] : ["watch"],
      () => watchTranscript(models, url, "essential", clip),
      (heard) => !heard.partial && heard.cues.length > 0,
    );
    await bucket.put(key, JSON.stringify(all), {
      httpMetadata: { contentType: "application/json" },
    });
    watched = true;
  }
  const heard = all.flatMap((stretch) => stretch.heard ?? []);
  const partial = heard.some((part) => part.partial);
  // Kept while something is missing: making it again starts from there.
  if (!partial) await bucket.delete(key);
  return {
    // One heard before the model was told where to listen may hold the whole video.
    cues: all.flatMap((stretch) => within(stretch.heard?.cues ?? [], stretch)),
    language: heard.find((part) => part.language)?.language ?? null,
    partial,
  };
}
