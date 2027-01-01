/** How long a text is and how much of it is left, said the same way in the web app and the iPhone app. */
import type { Block } from "@library/schema";
import { contentText } from "./text";

/**
 * Words a minute, for "12 min left": the average for silent reading of non-fiction in English
 * (Brysbaert, 2019). It is an estimate for one line of small print, not a measure of the owner.
 */
export const WORDS_A_MINUTE = 238;

/** The words of a text. A language written without spaces is counted by its own words. */
export function countWords(text: string): number {
  if (typeof Intl.Segmenter === "function") {
    let words = 0;
    for (const part of new Intl.Segmenter(undefined, { granularity: "word" }).segment(text))
      if (part.isWordLike) words += 1;
    return words;
  }
  return text.split(/\s+/).filter(Boolean).length;
}

/** The text without what is folded under its players, wherever they stand in it. */
const withoutTranscripts = (blocks: Block[]): Block[] =>
  JSON.parse(
    JSON.stringify(blocks, (key, value) => (key === "transcript" ? undefined : value)),
  ) as Block[];

/** The words on the way to the end of a text. */
export const wordsToRead = (blocks: Block[]): number =>
  countWords(contentText(withoutTranscripts(blocks)));

/**
 * "12 min left" for a text of `words` that is read up to `fraction`. Null at the end, and for a
 * text that takes under a minute from start to end, where the line would say nothing.
 */
export function timeLeft(words: number, fraction: number): string | null {
  if (words < WORDS_A_MINUTE || fraction >= 1) return null;
  const minutes = Math.max(1, Math.ceil((words * (1 - fraction)) / WORDS_A_MINUTE));
  if (minutes < 60) return `${minutes} min left`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min left` : `${hours} h left`;
}
