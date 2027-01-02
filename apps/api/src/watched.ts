/**
 * The transcript of a whole YouTube video from the video model (decision 1897). The model's answer
 * has a limit, and a talk of some hours does not fit in one: a long video is watched in stretches,
 * and each is kept when it is done, so that another try, or making a broken transcript again, asks
 * only for what is missing.
 */
import { type Cue, type Models, watchTranscript } from "@library/ai";

/** A video up to this long is watched in one go: an answer holds about two and a half hours. */
const ONE_GO = 90 * 60;
/** Seconds of a stretch of a longer one, and of one whose answer broke and is asked for again. */
const STRETCH = 60 * 60;
const SHORTER = 20 * 60;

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
  return before;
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
  for (const stretch of all) {
    if (stretch.heard) continue;
    const { start, end } = stretch;
    const clip = end !== null && all.length > 1 ? { start, end } : undefined;
    stretch.heard = await once(
      clip ? ["watch", `${start}-${end}`] : ["watch"],
      () => watchTranscript(models, url, "essential", clip),
      (heard) => !heard.partial && heard.cues.length > 0,
    );
    await bucket.put(key, JSON.stringify(all), {
      httpMetadata: { contentType: "application/json" },
    });
  }
  const heard = all.flatMap((stretch) => stretch.heard ?? []);
  const partial = heard.some((part) => part.partial);
  // Kept while something is missing: making it again starts from there.
  if (!partial) await bucket.delete(key);
  return {
    cues: heard.flatMap((part) => part.cues),
    language: heard.find((part) => part.language)?.language ?? null,
    partial,
  };
}
