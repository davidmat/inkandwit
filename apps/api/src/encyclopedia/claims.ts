/**
 * Whether a sentence says what its sources say, as far as code can tell without a model (decision
 * 1831). What survives a translation is looked at first: a figure or a year, which a source either
 * gives or does not, and a name. What is left is the wording, which says something only when the
 * source is in English, as the page is (decision 231).
 *
 * A figure none of the cited sources gives is refused when the sentence is written (`checkBody`).
 * Anything less certain is kept and marked: the page shows the sentence as one to check, and the
 * next upkeep run of the page is handed it.
 */

/** What a sentence cites, as its words are compared with it. */
export interface ClaimSource {
  /** The source's own words. */
  text: string;
  /** What was written about it: its summary and key points, and what its pictures show. */
  about?: string;
  /** What the page may say of it without quoting: its title and its days. */
  known?: string;
}

/** Why a sentence is marked as one to check. */
export type DoubtWhy = "figure" | "name" | "wording";

/** A sentence is supported when at least this share of its content words is in its sources. */
export const SUPPORT_THRESHOLD = 0.6;

const MARK = /\[[a-z]+:[A-Za-z0-9-]+\]/g;

const ENGLISH = new Set(
  "the of and to in is that it for on as with are was be by this which from or an at not have has but their they its can more these also than been were one when how what there such into".split(
    " ",
  ),
);
/** Common words of the other languages the owner reads, which English text rarely uses. */
const OTHER = new Set(
  "le la les des et est une dans pour sur qui que pas avec sont du au aux der die das und ist nicht mit sich auf ein eine den dem zu el los las del por una con para es como pero het een van dat zijn niet ook voor op il della sono non per gli uma não os em para".split(
    " ",
  ),
);

/** Whether a text's common words are English ones. A text too short to tell passes. */
export function inEnglish(text: string): boolean {
  const sample = text.slice(0, 20_000);
  const words = (sample.toLowerCase().match(/\p{L}+/gu) ?? []) as string[];
  // Arabic, Greek or Japanese has words of neither list: its letters say it.
  const letters = sample.match(/\p{L}/gu)?.length ?? 0;
  if (letters >= 40 && (sample.match(/\p{Script=Latin}/gu)?.length ?? 0) < letters / 2)
    return false;
  if (words.length < 20) return true;
  let english = 0;
  let other = 0;
  for (const word of words) {
    if (ENGLISH.has(word)) english++;
    else if (OTHER.has(word)) other++;
  }
  return english >= other;
}

/** Short or common words that say nothing about whether a source supports a sentence. */
const STOP = new Set(
  "the a an of and or to in on at by for with from into onto over under is are was were be been being has have had do does did not no this that these those it its their there here which who whom whose what when where why how than then also more most less such as so but if can could may might must should would will about after before between both each few many much other some any all one two three per via owner owners library page pages item items source sources says said shows highlight highlighted note notes".split(
    " ",
  ),
);

/** The words of a text that carry its meaning: lower case, letters and digits, not stop words. */
export function contentWords(text: string): string[] {
  const words = text
    .replace(MARK, " ")
    .replace(/[‘’]/g, "'")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu);
  return (words ?? []).filter((w) => w.length > 2 && !STOP.has(w));
}

/** A crude stem, so "archives", "archived" and "archiving" match "archive". */
const stem = (word: string) => word.replace(/(?:ing|ed|es|s|ly)$/u, "").slice(0, 7);

const SMALL =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
/** Words that give a figure: "half of all links" is 50%, "a dozen" is 12. */
const WORDS: [RegExp, string[]][] = [
  [/\bhal(?:f|ves)\b/gi, ["50", "0.5"]],
  [/\bquarters?\b/gi, ["25", "75", "0.25"]],
  [/\bthirds?\b/gi, ["33", "66", "67"]],
  [/\bfifths?\b/gi, ["20", "40", "60", "80"]],
  [/\bdozens?\b/gi, ["12"]],
  [/\bhundreds?\b/gi, ["100"]],
  [/\bthousands?\b/gi, ["1000"]],
  [/\bmillions?\b/gi, ["1000000"]],
  [/\bbillions?\b/gi, ["1000000000"]],
  [/\b(?:double[ds]?|twice)\b/gi, ["100", "200"]],
];

const MAGNITUDE: [RegExp, number][] = [
  [/^\s?(?:k|thousand|tausend|duizend|mille|mil)(?![\p{L}\p{N}])/iu, 1e3],
  [/^\s?(?:m|mn|mln|mio|million(?:s|en)?|miljoen|millones|millón|milioni)(?![\p{L}\p{N}])/iu, 1e6],
  [/^\s?(?:b|bn|mld|mrd|billions?|milliards?|milliarden?|miljard|miliardi)(?![\p{L}\p{N}])/iu, 1e9],
];

const NUMBER = /\d{1,3}(?:[,. \u00a0\u202f'’]\d{3})+(?:[.,]\d+)?(?!\d)|\d+(?:[.,]\d+)?/g;

/** Digits of other scripts, and digits written wide, as plain ones. */
const plainDigits = (text: string) =>
  text
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\uff10-\uff19]/g, (d) => String(d.charCodeAt(0) - 0xff10));

interface Figure {
  /** As the text has it. */
  said: string;
  /** What it may be read as: "1.234" is a thousand or a little over one; "2 million" is 2000000. */
  forms: string[];
  /** Small and round enough to be counted or written out by the one who tells it. */
  small: boolean;
}

/** The figures written in digits in a text, ordinals ("19th") left out. */
function figuresIn(raw: string): Figure[] {
  const text = plainDigits(raw.replace(MARK, " "));
  const out: Figure[] = [];
  for (const match of text.matchAll(NUMBER)) {
    const said = match[0];
    const after = text.slice(match.index + said.length, match.index + said.length + 14);
    if (/^(?:st|nd|rd|th)\b/i.test(after)) continue;
    const forms = new Set<string>();
    const grouped = /^\d{1,3}(?:[,. \u00a0\u202f'’]\d{3})+/.exec(said)?.[0];
    if (grouped) {
      const rest = said.slice(grouped.length).replace(",", ".");
      forms.add(String(Number(`${grouped.replace(/\D/g, "")}${rest}`)));
    }
    const decimal = Number(said.replace(",", "."));
    if (!Number.isNaN(decimal)) forms.add(String(decimal));
    const scale = MAGNITUDE.find(([pattern]) => pattern.test(after))?.[1];
    if (scale) for (const form of [...forms]) forms.add(String(Math.round(Number(form) * scale)));
    const percent = /^\s?(?:%|per ?cent|percentage)/i.test(after);
    out.push({
      said: `${said}${percent ? "%" : ""}`,
      forms: [...forms],
      small: Number.isInteger(decimal) && decimal < 13 && !percent && !scale,
    });
  }
  return out;
}

/** Every figure a text gives, in digits or in words. */
function figuresGiven(text: string): Set<string> {
  const given = new Set(figuresIn(text).flatMap((f) => f.forms));
  for (const [pattern, forms] of WORDS)
    if (text.match(pattern)) for (const f of forms) given.add(f);
  for (const word of text.toLowerCase().match(/[a-z]+(?:-[a-z]+)?/g) ?? []) {
    const [tens, unit] = word.split("-") as [string, string | undefined];
    const small = SMALL.indexOf(word);
    if (small >= 0) given.add(String(small));
    const ten = TENS.indexOf(tens);
    if (ten >= 0) given.add(String((ten + 2) * 10 + (unit ? Math.max(0, SMALL.indexOf(unit)) : 0)));
  }
  return given;
}

/** The sets made once for each source, since many sentences of a page cite the same few. */
interface Read {
  own: Set<string>;
  all: Set<string>;
  stems: Set<string>;
  english: boolean;
  /** Whether there are own words to hold a figure against, and not only a title. */
  whole: boolean;
}
const read = new WeakMap<ClaimSource, Read>();

function readOf(source: ClaimSource): Read {
  const kept = read.get(source);
  if (kept) return kept;
  const known = figuresGiven(source.known ?? "");
  const own = new Set([...figuresGiven(source.text), ...known]);
  const made: Read = {
    own,
    all: new Set([...own, ...figuresGiven(source.about ?? "")]),
    stems: new Set(
      contentWords([source.text, source.about, source.known].filter(Boolean).join("\n")).map(stem),
    ),
    english: inEnglish(source.text || source.about || ""),
    whole: source.text.length >= 400,
  };
  read.set(source, made);
  return made;
}

/**
 * The figures of a sentence that none of its sources gives, in any form: invented, or from
 * somewhere else. A number under 13 may have been counted, and a small one may be written out in a
 * source in another language, so those are let through.
 */
export function inventedFigures(sentence: string, sources: ClaimSource[]): string[] {
  if (!sources.length) return [];
  const reads = sources.map(readOf);
  const english = reads.some((r) => r.english);
  return figuresIn(sentence)
    .filter(
      (f) => !f.small && (english || f.forms.some((n) => Number(n) >= 100 || n.includes("."))),
    )
    .filter((f) => !f.forms.some((form) => reads.some((r) => r.all.has(form))))
    .map((f) => f.said);
}

/** Capitalised words that name a day, a month or a language rather than somebody or something. */
const NOT_NAMES = new Set(
  "january february march april may june july august september october november december monday tuesday wednesday thursday friday saturday sunday english french german dutch spanish italian portuguese arabic chinese japanese russian european american british internet web section chapter figure table".split(
    " ",
  ),
);

/** The names in a sentence: capitalised words that do not open it, a clause or a quotation. */
function namesIn(sentence: string): string[] {
  const text = sentence.replace(MARK, " ").replace(/[*_`]/g, "");
  const names: string[] = [];
  for (const match of text.matchAll(/(?<![\p{L}\p{N}'’.-])\p{Lu}[\p{L}\p{N}]{2,}/gu)) {
    const before = text.slice(0, match.index).trimEnd();
    if (!before || /[.:;!?…“"«„‘(—–-]$/.test(before)) continue;
    if (!NOT_NAMES.has(match[0].toLowerCase())) names.push(match[0]);
  }
  return names;
}

/** The share of a sentence's content words found in the given source texts (0 to 1). */
export function support(sentence: string, sources: (string | ClaimSource)[]): number {
  const words = contentWords(sentence);
  if (!words.length) return 1;
  const reads = sources.map((s) => readOf(typeof s === "string" ? { text: s } : s));
  return words.filter((w) => reads.some((r) => r.stems.has(stem(w)))).length / words.length;
}

/**
 * How well a sentence is supported (0 to 1): by its wording where a source is in English, and by
 * its figures alone where none is, since an English sentence shares few words with a Dutch text
 * however faithful it is.
 */
export function supportOf(sentence: string, sources: ClaimSource[]): number {
  if (!sources.length) return 0;
  if (sources.map(readOf).some((r) => r.english)) return support(sentence, sources);
  return inventedFigures(sentence, sources).length ? 0 : 1;
}

/** Why a sentence is one to check against its sources, or null when code sees no reason. */
export function doubt(sentence: string, sources: ClaimSource[]): DoubtWhy | null {
  // A source whose words are not at hand can be no reason to doubt what cites it.
  if (!sources.length || sources.some((s) => !s.text && !s.about)) return null;
  const reads = sources.map(readOf);
  if (inventedFigures(sentence, sources).length) return "figure";
  // A figure only the summary gives, of a source whose own words are here: the summary's mistake.
  if (reads.every((r) => r.whole)) {
    const only = figuresIn(sentence).some(
      (f) => !f.small && !f.forms.some((form) => reads.some((r) => r.own.has(form))),
    );
    if (only) return "figure";
  }
  if (!reads.some((r) => r.english)) return null;
  const stems = (name: string) => {
    const word = stem(name.toLowerCase());
    return reads.some(
      (r) =>
        r.stems.has(word) ||
        (word.length >= 5 && [...r.stems].some((s) => s.startsWith(word.slice(0, 5)))),
    );
  };
  if (namesIn(sentence).some((name) => !stems(name))) return "name";
  return support(sentence, sources) < SUPPORT_THRESHOLD ? "wording" : null;
}

/** The passage of a source a sentence rests on, as a citation shows it (decision 1838). */
export interface Passage {
  quote: string;
  /** In the source's own words, so a reader can be opened at it; else a key point of it. */
  verbatim: boolean;
}

/** Longest passage shown, and how much of a source is looked through for one. */
const PASSAGE_CHARS = 300;
const LOOKED_THROUGH = 400_000;
/** A passage is shown when it has at least this share of the sentence's content words, and three. */
const PASSAGE_SHARE = 0.5;

/** A text in pieces of at most a sentence, each exactly as it stands in the text. */
function pieces(text: string): string[] {
  return text
    .slice(0, LOOKED_THROUGH)
    .split(/\n+|(?<=[.!?…]["”’»)\]]?)\s+/)
    .map((piece) => piece.trim())
    .filter((piece) => piece.length >= 20)
    .map((piece) =>
      piece.length <= PASSAGE_CHARS ? piece : piece.slice(0, PASSAGE_CHARS).replace(/\s+\S*$/, ""),
    );
}

const cut = new WeakMap<
  ClaimSource,
  Record<"text" | "about", { quote: string; stems: Set<string> }[]>
>();

function cutOf(source: ClaimSource) {
  const kept = cut.get(source);
  if (kept) return kept;
  const of = (text: string) =>
    pieces(text).map((quote) => ({ quote, stems: new Set(contentWords(quote).map(stem)) }));
  // The title and the address stand with a source's words, and are no passage of it.
  const made = {
    text: of(source.text).filter(
      (p) => !/^https?:\/\//.test(p.quote) && !source.known?.includes(p.quote),
    ),
    about: of(source.about ?? ""),
  };
  cut.set(source, made);
  return made;
}

/** Where a source says what a sentence says: the passage that shares most of its words, or null. */
export function passageOf(sentence: string, source: ClaimSource): Passage | null {
  const words = [...new Set(contentWords(sentence).map(stem))];
  if (words.length < 3) return null;
  const { text, about } = cutOf(source);
  for (const [list, verbatim] of [
    [text, true],
    [about, false],
  ] as const) {
    let best: { quote: string; shared: number } | null = null;
    for (const piece of list) {
      const shared = words.filter((w) => piece.stems.has(w)).length;
      if (shared > (best?.shared ?? 0)) best = { quote: piece.quote, shared };
    }
    if (best && best.shared >= 3 && best.shared / words.length >= PASSAGE_SHARE)
      return { quote: best.quote, verbatim };
  }
  return null;
}

/** Whether two titles name the same thing in nearly the same words: "Spaced-repetition systems". */
export function titlesAlike(a: string, b: string): boolean {
  const [one, two] = [a, b].map((title) => new Set(contentWords(title).map(stem))) as [
    Set<string>,
    Set<string>,
  ];
  if (!one.size || !two.size) return false;
  const shared = [...one].filter((word) => two.has(word)).length;
  return shared / (one.size + two.size - shared) >= 0.6;
}
