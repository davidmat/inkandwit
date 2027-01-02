/**
 * Plain lines of prose: what a model's answer is held to before it is stored, and where a
 * sentence ends. Also used for the pages of the Encyclopedia, so that the code that cites each
 * sentence and the check that looks for the citations agree.
 */

/** A piece that ends here ends in an initial or a short form ("A.B.", "U.S.", "Dr."). */
const SHORT_FORM =
  /(?:^|[\s(["“‘'.])(?:\p{Lu}|Mr|Mrs|Ms|Dr|Prof|St|Sr|Jr|vs|No|Nos|Fig|Vol|Gen|Gov|Sen|Rep|Lt|Col|Capt|Sgt|Mt|Ft|Inc|Ltd|Co|Corp|approx|ca|cf|e\.g|i\.e)\.$/u;

/** Pieces of a split text, with a piece that ends in a short form joined to the one after it. */
export function joinShortForms(pieces: string[]): string[] {
  const out: string[] = [];
  let open = false;
  for (const piece of pieces) {
    if (open) out[out.length - 1] += ` ${piece}`;
    else out.push(piece);
    open = SHORT_FORM.test(piece);
  }
  return out;
}

/** The sentences of one line of plain prose. */
export function sentences(line: string): string[] {
  return joinShortForms(
    line
      .trim()
      .split(/(?<=[.!?…][)"”’»]*)\s+(?=[\p{Lu}\p{N}"“‘«(])/u)
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

/**
 * A model's line as plain text: one line, without Markdown's marks for emphasis, code, headings
 * and lists, and without anything that looks like a citation of ours. Underscores and asterisks
 * inside a word or a sum (`snake_case`, `2 * 3`) stay.
 */
export function plainLine(text: string): string {
  return text
    .replace(/\[(?:item|highlight|note|figure):[^\]]*\]/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:(?:[-*+•>]|#{1,6})\s+)+/, "")
    .replace(/`+([^`]+)`+/g, "$1")
    .replace(/(\*{1,3})(?=\S)([^*]*[^*\s])\1/g, "$2")
    .replace(/(?<![\p{L}\p{N}_])(_{1,3})(?=\S)([^_]*[^_\s])\1(?![\p{L}\p{N}_])/gu, "$2")
    .replace(/\s+/g, " ")
    .trim();
}

/** Scripts written without spaces between words: a word there is about two characters. */
const UNSPACED =
  /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/gu;

/** How many words a text has, in any script. Figures and marks by themselves are none. */
export function wordsIn(text: string): number {
  const unspaced = text.match(UNSPACED)?.length ?? 0;
  const spaced = text.replace(UNSPACED, " ").match(/\p{L}[\p{L}\p{M}\p{N}'’-]*/gu)?.length ?? 0;
  return spaced + Math.ceil(unspaced / 2);
}

/**
 * A text held to a number of words. Past it, the sentences that fit are kept, and always the
 * first; a first sentence of over twice the number is cut, and says so with an ellipsis.
 */
export function heldTo(text: string, words: number): string {
  const count = (t: string) => t.split(/\s+/).filter(Boolean).length;
  if (count(text) <= words) return text;
  const [first = "", ...rest] = sentences(text);
  let kept = first;
  for (const sentence of rest) {
    if (count(`${kept} ${sentence}`) > words) break;
    kept = `${kept} ${sentence}`;
  }
  if (count(kept) <= 2 * words) return kept;
  return `${kept
    .split(/\s+/)
    .slice(0, 2 * words)
    .join(" ")
    .replace(/[\s,;:.–—-]+$/, "")}…`;
}
