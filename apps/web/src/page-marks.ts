/**
 * What is marked in the words of an Encyclopedia page when they are drawn: the sentences a
 * revision added (decision 1951), and the titles of the pages it links to (decision 1594).
 */

/** Characters no text has, around a sentence that is marked: they pass through the page's parser. */
const [OPEN, CLOSE] = ["\uE000", "\uE001"];

/** A body with each of these sentences, as it stands there, between the marks. */
export function markSentences(body: string, sentences: string[]): string {
  let out = body.replaceAll(OPEN, "").replaceAll(CLOSE, "");
  // Longest first: a sentence that is a part of another is then marked inside it, not the reverse.
  for (const sentence of [...new Set(sentences)].sort((a, b) => b.length - a.length))
    if (sentence.trim()) out = out.replaceAll(sentence, () => `${OPEN}${sentence}${CLOSE}`);
  return out;
}

/** Reads marked words in the page's order, and says of each run whether it is in a mark. */
export function markedRuns(): (words: string) => { words: string; marked: boolean }[] {
  let depth = 0;
  return (text) => {
    const runs: { words: string; marked: boolean }[] = [];
    for (const piece of text.split(/([\uE000\uE001])/)) {
      if (piece === OPEN) depth++;
      else if (piece === CLOSE) depth = Math.max(0, depth - 1);
      else if (piece) runs.push({ words: piece, marked: depth > 0 });
    }
    return runs;
  };
}

const escaped = (words: string) => words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Finds the first mention of each page's exact title, in the page's order: a whole name, never a
 * part of a longer word. Of two titles that begin alike the longer is meant.
 */
export function titleLinks(
  pages: { id: string; title: string }[],
): (words: string) => (string | { id: string; title: string })[] {
  const left = new Map<string, string>();
  for (const { id, title } of pages)
    if (title.trim() && !left.has(title.trim())) left.set(title.trim(), id);
  return (text) => {
    const out: (string | { id: string; title: string })[] = [];
    let rest = text;
    while (left.size && rest) {
      const names = [...left.keys()].sort((a, b) => b.length - a.length).map(escaped);
      const found = new RegExp(
        `(?<![\\p{L}\\p{N}])(?:${names.join("|")})(?![\\p{L}\\p{N}])`,
        "u",
      ).exec(rest);
      if (!found) break;
      const title = found[0];
      if (found.index) out.push(rest.slice(0, found.index));
      out.push({ id: left.get(title) as string, title });
      left.delete(title);
      rest = rest.slice(found.index + title.length);
    }
    if (rest) out.push(rest);
    return out;
  };
}
