/**
 * The words of a search (decision 1850). A question or a phrase is more than its words: small ones
 * ("how", "the") say nothing about what is looked for, and the text may use another form of a word
 * than the question does. What is here decides which words count and what each of them finds.
 */

/** At most this many words of a query are looked for. */
const MOST_WORDS = 12;

/**
 * Words that carry no subject, in the languages a library here mostly holds. A word that is small
 * in one language and not in another ("die") is left out only beside words that are not small.
 */
const SMALL = new Set(
  `a an and any are as at be been but by can could did do does doesn don for from get had has have he
  her his how i if in into is isn it its just like many me more most much my no not of on one or our
  out over she should so some such than that the their them then there these they this those to too
  was we were what when where which who whom whose why will with would you your about
  de het een en van ik te dat die in niet zijn is was op aan met als voor er maar om hem dan zou of
  wat mijn men dit zo door over ze zich bij ook tot je mij uit der daar naar heb hoe heeft hebben
  deze u want nog zal me zij nu ge geen omdat iets worden waarom welke wie waar wanneer kan
  der die das den dem des ein eine einer eines einem einen und oder aber ist sind war waren wird
  werden wurde mit von vom zu zum zur im am auf aus bei nach vor für über unter durch nicht kein
  keine ich du er sie es wir ihr man wie was wer wo wann warum welche welcher welches kann sich auch
  le la les l un une des du d et ou où mais est sont était dans par pour sur avec sans ce cet cette
  ces qui que quoi quel quelle comment pourquoi quand je tu il elle on nous vous ils elles ne pas
  plus se sa son ses au aux y à
  el los las lo una unos unas del al y o pero es son era en por para con sin su sus como qué cómo
  cuándo dónde quién porque se no más
  il gli i uno della delle dei degli di da nel nella con per tra fra che chi come quando dove perché
  sono è non si più`
    .split(/\s+/)
    .filter(Boolean),
);

export const wordsOf = (q: string): string[] => q.match(/[\p{L}\p{N}]+/gu) ?? [];

/** The words a query is about: without the small ones, unless it has no others. */
export function tellingWords(q: string): string[] {
  const all = [...new Set(wordsOf(q).map((word) => word.toLowerCase()))];
  const telling = all.filter((word) => !SMALL.has(word) && (word.length > 1 || /\d/.test(word)));
  return (telling.length ? telling : all).slice(0, MOST_WORDS);
}

/** A word without the ending of a plural or of a verb: what its other forms begin with. */
export function stem(word: string): string {
  if (/ies$/.test(word) && word.length > 6) return word.slice(0, -3);
  if (/(?:x|ch|sh|ss|z)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && /[^sui]s$/.test(word)) return word.slice(0, -1);
  if (word.length > 7 && word.endsWith("ing")) return word.slice(0, -3);
  if (word.length > 6 && /[^e]ed$/.test(word)) return word.slice(0, -2);
  return word;
}

/** What finds one word in the index: every word that begins as it does, or a short word itself. */
function formsOf(word: string): string {
  const root = stem(word);
  if (root.length > 3) return `"${root}"*`;
  return `(${[...new Set([word, root, `${root}s`])].map((form) => `"${form}"`).join(" OR ")})`;
}

/**
 * The second keyword query, for a search whose words are not all in one text: what finds each word
 * by itself, and how many of them a text has to hold. Null when it could find nothing the first
 * query did not.
 */
export function looseQuery(q: string): { words: string[]; need: number } | null {
  const telling = tellingWords(q);
  const [only] = telling;
  if (!only) return null;
  if (telling.length === 1 && wordsOf(q).length === 1 && stem(only) === only) return null;
  // More than half of them, so two words are both needed and one of three may be missing.
  return { words: telling.map(formsOf), need: Math.floor(telling.length / 2) + 1 };
}
