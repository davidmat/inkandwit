/**
 * The transcript of a whole YouTube video from the video model (decision 1897). The model's answer
 * has a limit, and a talk of some hours does not fit in one: a long video is watched in stretches,
 * and each is kept when it is done, so that another try, or making a broken transcript again, asks
 * only for what is missing. What a call takes goes by what is said in it: an hour took seven minutes
 * on staging, where a call may take eight (#1271). So an answer is read while it is written, and
 * when its time is up the stretch ends where the last line did: the rest is a stretch of its own
 * (decision 2000). Each call is given the sound of the whole video (decision 1988), so more and
 * shorter stretches would cost more.
 */
import { CallTimedOut, type Cue, type Models, watchTranscript, within } from "@library/ai";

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

/** An answer that was ended for its time and got less far than this brings the video no further. */
const LEAST = 60;
/** With less than this left, nothing is asked again for it. */
const NOTHING_LEFT = 5;
/**
 * The model also ends an answer by itself long before the stretch ends: on staging it wrote down
 * two minutes of a talk of two hours, in valid JSON. With more than this left after the last line,
 * the rest counts as not heard.
 */
const QUIET = 3 * 60;

/** What is kept of a video until it was watched to its end. */
interface Kept {
  all: Stretch[];
  /** The calls made for it so far, over every run, that were paid for. */
  asked: number;
}

/**
 * The calls a video may cost before it is left as it is: each of its stretches twice, and three
 * more. Without it a video that never ends would be paid for with every try of a day.
 */
export const mostCalls = (seconds: number | null) =>
  2 * Math.max(1, Math.ceil((seconds ?? 0) / STRETCH)) + 3;

/** That many calls were made and nothing of the video was heard. */
export class NeverHeard extends Error {
  constructor() {
    super("the video model was asked as often as it may be and wrote nothing down");
  }
}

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
  /** Answers that held nothing of it. */
  empty?: number;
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

/**
 * Whether an answer begins with what was written down before: the model went back to the video's
 * beginning, and its lines would be put where they were not said.
 */
function saidBefore(cues: Cue[], all: Stretch[]): boolean {
  const before = new Set(all.flatMap(({ heard }) => heard?.cues.map((cue) => cue.text) ?? []));
  const first = cues.slice(0, 3).filter((cue) => cue.text.length > 20);
  return first.length === 3 && first.every((cue) => before.has(cue.text));
}

/** An answer that holds the video's beginning once more, and not the stretch. */
class WentBack extends Error {
  constructor() {
    super("the video model went back to the beginning");
  }
}

type Answer = Awaited<ReturnType<typeof watchTranscript>>;

/** Where an answer stops when that is before its stretch does: what is said from there is missing. */
function endsAt({ cues, partial, until }: Answer, end: number | null): number | undefined {
  const last = cues.at(-1)?.end;
  if (until !== undefined || end === null || partial || last === undefined) return until;
  return last < end - QUIET ? last : undefined;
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
  // Until decision 2000 the stretches were kept alone.
  const before = (await (await bucket.get(key))?.json<Kept | Stretch[]>()) ?? null;
  const all = stretches(seconds, before && (Array.isArray(before) ? before : before.all));
  let asked = before && !Array.isArray(before) ? before.asked : 0;
  const most = mostCalls(seconds);
  const keep = () =>
    bucket.put(key, JSON.stringify({ all, asked } satisfies Kept), {
      httpMetadata: { contentType: "application/json" },
    });
  const began = Date.now();
  let watched = false;
  // One that is cut short leaves its rest behind it in the list.
  for (let at = 0; at < all.length; at++) {
    const stretch = all[at] as Stretch;
    if (stretch.heard) continue;
    // Never before one was watched, so each run brings the video on.
    if (watched && Date.now() - began >= WATCH_FOR_MS) throw new MoreToWatch();
    if (asked >= most) break;
    const { start, end } = stretch;
    const clip =
      end !== null && all.length > 1 ? { start, end, of: all.at(-1)?.end ?? end } : undefined;
    const asking = Date.now();
    const answer: Answer = await once(
      clip ? ["watch", `${start}-${end}`, "told 3"] : ["watch"],
      async () => {
        const heard = await watchTranscript(models, url, "essential", clip);
        if (saidBefore(heard.cues, all)) throw new WentBack();
        if (heard.until !== undefined && heard.until < start + LEAST)
          throw new CallTimedOut("the watch call");
        return heard;
      },
      (heard) => !heard.partial && endsAt(heard, end) === undefined && heard.cues.length > 0,
    ).catch(async (error: unknown) => {
      // It was paid for and brought nothing. A call that was refused, or not answered, was not.
      if (error instanceof CallTimedOut || error instanceof WentBack) {
        asked++;
        await keep();
      }
      throw error;
    });
    asked++;
    watched = true;
    const until = endsAt(answer, end);
    const { until: _, ...heard } = answer;
    // Figures alone: what the model made of a video shows nowhere else (#1271).
    console.info("a stretch of a video was watched", {
      start,
      end,
      until: heard.cues.at(-1)?.end ?? null,
      cues: heard.cues.length,
      calls: asked,
      partial: heard.partial,
      duration_ms: Date.now() - asking,
    });
    // Nothing at all of a part of a long video is asked once more. Then a shorter part is quiet,
    // and a long one is a hole that the transcript tells of.
    if (clip && !heard.cues.length && !heard.partial) {
      stretch.empty = (stretch.empty ?? 0) + 1;
      if (stretch.empty < 2) {
        await keep();
        at--;
        continue;
      }
      heard.partial = clip.end - clip.start > SHORTER;
    }
    stretch.heard = heard;
    if (until !== undefined && end === null) heard.partial = true;
    else if (until !== undefined && end !== null && until < end - NOTHING_LEFT) {
      stretch.end = until;
      all.splice(at + 1, 0, { start: until, end });
    }
    await keep();
  }
  const heard = all.flatMap((stretch) => stretch.heard ?? []);
  const partial = heard.length < all.length || heard.some((part) => part.partial);
  // The stage ends here, so nothing tries again by itself: the count over its tries was kept above.
  // Kept while something is missing: a member who has it made again starts there, with calls to spare.
  asked = 0;
  if (partial) await keep();
  else await bucket.delete(key);
  if (!heard.length) throw new NeverHeard();
  return {
    // One heard before the model was told where to listen may hold the whole video.
    cues: all.flatMap((stretch) => within(stretch.heard?.cues ?? [], stretch)),
    language: heard.find((part) => part.language)?.language ?? null,
    partial,
  };
}
