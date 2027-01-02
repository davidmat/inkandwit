/**
 * How each kind of speech model is asked, and how its answer is read (decision 1990). They differ
 * in the request's shape and in how they time what they hear: Whisper answers with timed
 * sentences, the others with timed words, which are put together here.
 */
import { languageCode } from "./enrich.ts";
import { base64, type Cue, parseVtt, type SpeechResult } from "./models.ts";

/** Workers AI's Whisper, Deepgram's models, and xAI's speech to text. */
export const SPEECH_PROTOCOLS = ["whisper", "deepgram", "xai"] as const;
export type SpeechProtocol = (typeof SPEECH_PROTOCOLS)[number];

/**
 * The largest file each is given whole, when it cannot be cut. xAI's goes inside an address
 * (`data:`) of at most 25 MB, which holds three quarters of that.
 */
export const WHOLE_BYTES: Record<SpeechProtocol, number> = {
  whisper: 24 * 1024 * 1024,
  deepgram: 24 * 1024 * 1024,
  xai: 18 * 1024 * 1024,
};

export interface SpeechOptions {
  language?: string;
  prompt?: string;
  /** What kind of file the audio is. */
  mediaType?: string;
}

/** What kind of file the audio is, where nobody said: by how a WAV and an Ogg file begin. */
function typeOf(audio: Uint8Array): string {
  const start = String.fromCharCode(...audio.subarray(0, 4));
  return start === "RIFF" ? "audio/wav" : start === "OggS" ? "audio/ogg" : "audio/mpeg";
}

export function speechBody(
  protocol: SpeechProtocol,
  audio: Uint8Array,
  { language, prompt, mediaType: said = typeOf(audio) }: SpeechOptions,
): Record<string, unknown> {
  const mediaType = said === "application/ogg" ? "audio/ogg" : said;
  if (protocol === "deepgram")
    return {
      audio: { body: audio, contentType: mediaType },
      // Without one of the two it takes everything for English.
      ...(language ? { language } : { detect_language: true }),
      punctuate: true,
    };
  // It hears any language by itself: a language only says how to write numbers.
  if (protocol === "xai") return { file: `data:${mediaType};base64,${base64(audio)}` };
  return {
    audio: base64(audio),
    ...(language ? { language } : {}),
    ...(prompt ? { initial_prompt: prompt } : {}),
  };
}

/**
 * A body as the `AI` binding takes it. Deepgram's models want the sound itself as a stream, and
 * refuse it written as text; a stream cannot go through the gateway, so such a call goes to
 * Workers AI directly (decision 1995).
 */
export function bindingBody(body: unknown): { body: unknown; direct: boolean } {
  const audio = (body as { audio?: { body?: unknown } } | null)?.audio;
  if (!(audio?.body instanceof Uint8Array)) return { body, direct: false };
  const stream = new Response(audio.body as Uint8Array<ArrayBuffer>).body;
  return { body: { ...(body as object), audio: { ...audio, body: stream } }, direct: true };
}

interface Word {
  start: number;
  end: number;
  text: string;
}

type Reply = {
  text?: unknown;
  vtt?: string;
  segments?: { start?: number; end?: number; text?: string }[];
  transcription_info?: { duration?: number; language?: string };
  metadata?: { duration?: number };
  duration?: number;
  language?: string;
  words?: { text?: string; start?: number; end?: number }[];
  results?: {
    channels?: {
      detected_language?: string;
      alternatives?: {
        transcript?: string;
        words?: { word?: string; punctuated_word?: string; start?: number; end?: number }[];
      }[];
    }[];
  };
};

/** What was heard, or null when the answer holds no text at all. */
export function readSpeech(protocol: SpeechProtocol, answer: unknown): SpeechResult | null {
  const wrapped = answer as { result?: Reply } | null | undefined;
  // A model of another provider than Cloudflare comes with its answer inside `result`.
  const reply = (wrapped?.result ?? wrapped ?? {}) as Reply;
  if (protocol === "deepgram") {
    const channel = reply.results?.channels?.[0];
    const heard = channel?.alternatives?.[0];
    if (typeof heard?.transcript !== "string") return null;
    const words = timed(
      (heard.words ?? []).map((w) => ({ ...w, text: w.punctuated_word ?? w.word })),
    );
    return {
      cues: cuesOf(asWritten(words, heard.transcript)),
      duration: reply.metadata?.duration ?? null,
      language: heardLanguage(channel?.detected_language),
    };
  }
  if (protocol === "xai") {
    if (typeof reply.text !== "string") return null;
    return {
      cues: cuesOf(asWritten(timed(reply.words ?? []), reply.text)),
      duration: reply.duration ?? null,
      language: heardLanguage(reply.language),
    };
  }
  const cues = reply.vtt ? parseVtt(reply.vtt) : timed(reply.segments ?? []);
  if (!cues.length && typeof reply.text !== "string") return null;
  return {
    cues,
    duration: reply.transcription_info?.duration ?? null,
    language: reply.transcription_info?.language ?? null,
  };
}

/** The pieces that have words and both their times. */
const timed = (pieces: { text?: string | undefined; start?: number; end?: number }[]): Word[] =>
  pieces.flatMap(({ text, start, end }) =>
    typeof start === "number" && typeof end === "number" && text?.trim()
      ? [{ start, end, text: text.trim() }]
      : [],
  );

/**
 * The words with the capitals and the punctuation of the whole text, which some models leave out
 * of the timed words. Where the two do not have as many words, they stay as they came.
 */
function asWritten(words: Word[], text: string): Word[] {
  const written = text.trim().split(/\s+/);
  if (written.length !== words.length) return words;
  return words.map((word, i) => ({ ...word, text: written[i] as string }));
}

const SENTENCE_ENDS = /[.!?…。！？]["'”’»)\]]*$/;
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}、。！？]/u;
/** A silence this long ends a line, and so do this many seconds without the end of a sentence. */
const PAUSE = 1.5;
const LONGEST = 20;

/** Words as lines of a sentence each. */
function cuesOf(words: Word[]): Cue[] {
  const cues: Cue[] = [];
  let open: Cue | null = null;
  for (const word of words) {
    if (open && (word.start - open.end >= PAUSE || word.end - open.start > LONGEST)) open = null;
    if (open) {
      const joined = NO_SPACES.test(open.text.at(-1) ?? "") && NO_SPACES.test(word.text[0] ?? "");
      open.text += `${joined ? "" : " "}${word.text}`;
      open.end = Math.max(open.end, word.end);
    } else {
      open = { ...word };
      cues.push(open);
    }
    if (SENTENCE_ENDS.test(word.text)) open = null;
  }
  return cues;
}

let codes: Map<string, string> | null = null;

/** A language's code, from a code or from its English name; null for what is neither. */
export function heardLanguage(said: string | undefined): string | null {
  const name = said?.trim().toLowerCase();
  if (!name) return null;
  const code = languageCode(name);
  if (code) return code;
  if (!codes) {
    const names = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });
    const letters = [..."abcdefghijklmnopqrstuvwxyz"];
    codes = new Map();
    for (const first of letters)
      for (const second of letters) {
        const known = names.of(first + second)?.toLowerCase();
        // The first of two codes for one name is the one in use, but for a few that were renamed.
        if (known && !codes.has(known))
          codes.set(known, Intl.getCanonicalLocales(first + second)[0] as string);
      }
  }
  return codes.get(name) ?? null;
}
