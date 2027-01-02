/**
 * Prompts and reply parsing for video and audio (docs/architecture.md, "Media"): a transcript from
 * the `watch` workload when the platform has none, and the visual pass.
 */
import { z } from "zod";
import { CallTimedOut } from "./deadline.ts";
import { parseLooseJson } from "./json.ts";
import { type Cue, type Models, parseJsonReply } from "./models.ts";
import type { Priority } from "./workloads.ts";

/** Generator labels of media renditions: workload alias and prompt version. */
export const WATCH_TRANSCRIPT_GENERATOR = "watch-transcript@1";
export const VISUAL_GENERATOR = "watch-visual@1";

/** Tokens the transcript of a video may take. */
export const TRANSCRIPT_TOKENS = 60_000;
const TRANSCRIPT_PROMPT = `Transcribe everything that is said in this video, word for word, in the language it is spoken in. Do not summarise, translate or leave anything out.

Answer with JSON only:
{"language": "<BCP 47 code of the spoken language>", "segments": [{"start": <seconds>, "end": <seconds>, "text": "<what is said>"}]}

Each segment is one to three sentences, in order, with start and end times in seconds from the start of the video. If nothing is spoken, answer {"language": "und", "segments": []}.`;

/**
 * What is added for one stretch of a long video (decision 1988). YouTube's videos reach the model
 * with the whole sound and only the pictures of the stretch, so it has to be told where to listen:
 * without this it wrote down the whole talk each time, and ran out of time.
 */
const stretchPrompt = (start: number, end: number) => `

Only what is said from second ${start} to second ${end} of the video (${clock(start)} to ${clock(end)}) belongs in the answer. You may hear more of the video than that: leave out everything said before and after. Give the times in seconds from the start of the whole video.`;

/** A second of a video as its player shows it, such as 1:02:03. */
function clock(second: number): string {
  const at = Math.floor(second);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${Math.floor(at / 3600)}:${two(Math.floor(at / 60) % 60)}:${two(at % 60)}`;
}

export const VISUAL_PROMPT = `You are making notes on a video for a personal library, so that it can be searched and read later without watching. The spoken words are transcribed separately: describe what is shown.

Note, in order, each slide, chart, diagram, demo, whiteboard, code listing and piece of on-screen text that matters. Copy on-screen text and code exactly. Name products, people and places that are shown. Skip talking heads and decoration.

Answer with JSON only:
{"scenes": [{"start": <seconds>, "end": <seconds>, "text": "<what is shown>"}]}

If nothing worth noting is shown, answer {"scenes": []}.`;

/** Seconds from a number, a numeric string, or a clock time such as "1:02:03" or "02:03.5". */
export function seconds(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value !== "string") return null;
  const parts = value.trim().split(":");
  if (parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return null;
  return parts.reduce((total, part) => total * 60 + Number(part), 0);
}

const Segment = z.object({
  start: z.unknown().optional(),
  end: z.unknown().optional(),
  text: z.unknown().optional(),
});

/**
 * A model's timed pieces. A long transcript can hold a few malformed segments (a missing or
 * unreadable time, no text); those are dropped rather than losing the whole transcript.
 */
const Segments = z.array(Segment).transform((segments) =>
  segments.flatMap((s) => {
    const start = seconds(s.start);
    const end = seconds(s.end) ?? start;
    return start !== null && end !== null && typeof s.text === "string"
      ? [{ start, end, text: s.text }]
      : [];
  }),
);

const TranscriptReply = z.object({
  language: z.string().optional(),
  segments: Segments,
});

const VisualReply = z.object({ scenes: Segments });

/**
 * Reads a transcript or scene reply, keeping what can be kept when the JSON breaks (issue #114).
 * On a long talk, Gemini's reply now and then turns to non-JSON part way through ("Expected
 * double-quoted property name"); every whole `{"start", "end", "text"}` piece is still taken, so
 * one bad spot costs a few lines and not the whole transcript.
 */
export function readTimedReply(
  text: string,
  list: "segments" | "scenes",
): {
  language?: string | undefined;
  pieces: unknown[];
  /** The JSON broke, so pieces may be missing: the reply was cut short or went wrong. */
  partial: boolean;
} {
  try {
    const reply = parseJsonReply(text) as Record<string, unknown> | null;
    const pieces = reply?.[list];
    if (Array.isArray(pieces))
      return {
        language: typeof reply?.language === "string" ? reply.language : undefined,
        pieces,
        partial: false,
      };
  } catch {
    // Salvaged below.
  }
  // Every innermost object that reads as JSON and has a start and a text, in any key order.
  const pieces = objectsIn(text).filter(
    (piece) => "start" in piece && "text" in piece && !Object.values(piece).some(isObject),
  );
  if (!pieces.length) throw new Error(`the video model's reply held no readable ${list}`);
  // The language only from before the list, so no piece's text can supply it.
  const head = text.slice(0, Math.max(0, text.indexOf(`"${list}"`)));
  const language = /"language"\s*:\s*"([^"\\]{1,20})"/.exec(head)?.[1];
  return { language, pieces, partial: true };
}

const isObject = (value: unknown) => typeof value === "object" && value !== null;

/**
 * Every `{…}` in the text that reads as a JSON object, innermost first where one holds another:
 * braces inside strings are skipped, and an object that never closes (a reply cut short) is
 * passed over for the ones inside it.
 */
function objectsIn(text: string): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  let from = 0;
  for (let open = text.indexOf("{", from); open >= 0; open = text.indexOf("{", from)) {
    const close = closingBrace(text, open);
    if (close >= 0) {
      try {
        const value = parseLooseJson(text.slice(open, close + 1));
        if (isObject(value) && !Array.isArray(value)) {
          const object = value as Record<string, unknown>;
          if (!Object.values(object).some(isObject)) {
            found.push(object);
            from = close + 1;
            continue;
          }
        }
      } catch {
        // Not JSON: look inside it.
      }
    }
    from = open + 1;
  }
  return found;
}

/** Where the brace at `open` closes, skipping strings; -1 when it never does. */
function closingBrace(text: string, open: number): number {
  let depth = 0;
  let inString = false;
  for (let at = open; at < text.length; at++) {
    const char = text[at];
    if (inString) {
      if (char === "\\") at++;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) return at;
  }
  return -1;
}

/** Cleans timed pieces from a model: drops empty ones, orders them and fixes inverted times. */
function cleanCues(cues: Cue[]): Cue[] {
  return cues
    .map((c) => ({ start: c.start, end: Math.max(c.start, c.end), text: c.text.trim() }))
    .filter((c) => c.text)
    .sort((a, b) => a.start - b.start);
}

/**
 * A stretch's times as the whole video's. The model gives them from the start of the stretch or
 * from the start of the video, whatever it was asked for.
 */
function inVideo(cues: Cue[], clip?: { start: number; end: number }): Cue[] {
  const [first] = cues;
  const middle = cues[Math.floor(cues.length / 2)];
  if (!clip || !first || !middle) return cues;
  // One that goes on where an answer was ended can be longer than what comes before it, so the
  // middle alone does not tell: times of its own start near nought.
  const own = first.start < Math.min(OWN_START, clip.start) || middle.start < clip.start;
  if (!own) return cues;
  return cues.map((cue) => ({
    ...cue,
    start: cue.start + clip.start,
    end: cue.end + clip.start,
  }));
}

/** Times that begin before this second are a stretch's own: one begins no earlier in the video. */
export const OWN_START = 60;

/**
 * Whether an answer as written so far has come to what is said from the stretch's end on. Its times
 * count from the start of the video, or from the stretch's own, as `inVideo` finds them.
 */
export function saidUntil({ start, end }: { start: number; end: number }) {
  const begins = /"start"\s*:\s*"?([\d.:]+)/;
  return (text: string): boolean => {
    const first = seconds(begins.exec(text)?.[1]);
    const last = seconds([...text.slice(-2_000).matchAll(new RegExp(begins, "g"))].at(-1)?.[1]);
    if (first === null || last === null) return false;
    return last >= (first < Math.min(OWN_START, start) ? end - start : end);
  };
}

/** What begins in the stretch: a model that heard the whole video may write down more. */
export const within = (cues: Cue[], { start, end }: { start: number; end: number | null }) =>
  cues.filter((cue) => cue.start >= start && (end === null || cue.start < end));

/**
 * A transcript of a public YouTube video, or of one stretch of it, from the video model. `until` is
 * there when the time was up before the end: what is said from that second on is still to be heard.
 */
export async function watchTranscript(
  models: Models,
  videoUrl: string,
  priority: Priority,
  clip?: { start: number; end: number; of?: number },
): Promise<{ cues: Cue[]; language: string | null; partial: boolean; until?: number }> {
  const { text, stopped } = await models.watchAsWritten(
    videoUrl,
    clip ? TRANSCRIPT_PROMPT + stretchPrompt(clip.start, clip.end) : TRANSCRIPT_PROMPT,
    priority,
    {
      json: true,
      low: true,
      thinking: "low",
      maxTokens: TRANSCRIPT_TOKENS,
      listening: { enough: clip ? saidUntil(clip) : () => false },
      ...(clip ? { clip } : {}),
    },
  );
  const read = readTimedReply(text, "segments");
  const reply = TranscriptReply.parse({ language: read.language, segments: read.pieces });
  const language = reply.language && reply.language !== "und" ? reply.language : null;
  const said = inVideo(cleanCues(reply.segments), clip);
  // A broken reply with no usable segment is a failure, not an empty transcript.
  if (read.partial && !said.length)
    throw new Error("the video model's reply held no readable segments");
  // None left is a stretch where nothing is said, and no fault: the words around it were heard.
  const cues = clip ? within(said, clip) : said;
  // Ended here and not by the model: its last line is cut, and nothing is missing before it.
  if (stopped === "time") {
    const until = cues.at(-1)?.end;
    if (until === undefined) throw new CallTimedOut("the watch call");
    return { cues, language, partial: false, until };
  }
  return { cues, language, partial: read.partial && stopped === null };
}

/** The visual pass over a public YouTube video: what is shown, in timed scenes. */
export async function visualPass(
  models: Models,
  videoUrl: string,
  priority: Priority,
): Promise<{ scenes: Cue[]; partial: boolean }> {
  const read = readTimedReply(
    await models.watch(videoUrl, VISUAL_PROMPT, priority, { json: true, maxTokens: 16_000 }),
    "scenes",
  );
  const reply = VisualReply.parse({ scenes: read.pieces });
  const scenes = cleanCues(reply.scenes);
  if (read.partial && !scenes.length)
    throw new Error("the video model's reply held no readable scenes");
  return { scenes, partial: read.partial };
}

/**
 * What the `describe` workload is asked about a captured image (decision 280). The bench asks the
 * same, so its scores hold for the app.
 */
export const DESCRIBE_INSTRUCTIONS =
  "You describe an image the owner of a personal library captured from something they read or watched, so they can find it again by searching. Say in two to four plain sentences what it shows: the subject, any text, numbers or labels that matter, and what a chart, diagram or code shows. Write in English. Do not guess beyond what is visible and given; do not start with 'This image'.";

/**
 * What the same workload is asked about a figure in a body (decision 1064): nobody captured it, so
 * the answer must not say so. The rest is the capture's wording, so the bench's scores still tell
 * what to expect of it.
 */
export const DESCRIBE_FIGURE_INSTRUCTIONS =
  "You describe a figure in something the owner of a personal library saved to read, so they can find it again by searching. Say in two to four plain sentences what it shows: the subject, any text, numbers or labels that matter, and what a chart, diagram or code shows. Write in English. Do not guess beyond what is visible and given; do not start with 'This image'.";
