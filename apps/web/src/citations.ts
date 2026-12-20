/**
 * Citation marks as a draft's editor shows them (#389, decision 838). The stored text ties a
 * claim to its source with a mark such as `[highlight:<id>]`: an id nobody can read, in the
 * middle of a sentence. The editor shows `[source 2]` there, the number that source carries in
 * the Sources list beside the text, and the mark comes back before anything is saved, copied or
 * counted. Nothing is lost either way: text that cannot make the round trip is shown as stored.
 */
import { CITATION_MARK } from "@library/schema";

/**
 * `[source 2]`, as the editor shows a mark. No leading zero: one number has one spelling. The
 * space is typed as a space and shown as one that does not break, so a line never ends in the
 * middle of a mark.
 */
const NUMBER = /\[source[ \u00a0]([1-9]\d{0,3})\]/g;

/** A source's number as the editor writes it. */
export const numberMark = (n: number) => `[source\u00a0${n}]`;

/** `type:id` of each of a draft's citations, in the order of their numbers. */
export function citationKeys(citations: readonly { type: string; id: string }[]): string[] {
  return citations.map((c) => `${c.type}:${c.id}`);
}

/**
 * Whether a stored text can be shown with numbers. Not when it already holds the words of a
 * number a source has (somebody typed "[source 1]" where no mark stood): those words would come
 * back as a mark.
 */
export function numberable(body: string, keys: readonly string[]): boolean {
  for (const [, n] of body.matchAll(NUMBER)) if (Number(n) <= keys.length) return false;
  return true;
}

/** The stored text as the editor shows it: each mark of a listed source as its number. */
export function withNumbers(body: string, keys: readonly string[]): string {
  return body.replace(CITATION_MARK, (mark, type: string, id: string) => {
    const n = keys.indexOf(`${type}:${id}`) + 1;
    return n ? numberMark(n) : mark;
  });
}

/** The editor's text as it is stored: each number a source has as that source's mark. */
export function withMarks(text: string, keys: readonly string[]): string {
  return text.replace(NUMBER, (number, n: string) => {
    const key = keys[Number(n) - 1];
    return key ? `[${key}]` : number;
  });
}
