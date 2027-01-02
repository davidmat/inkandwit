/**
 * The text rules of a generated page, without the database: how a body is split into sections and
 * sentences, the citations each sentence carries, and the checks a body must pass before it is
 * stored (decision 214: every sentence cites; decision 231: English, quotes in their own
 * language). Kept pure so the same rules run in tests, in the tools and in the API.
 */
import { joinShortForms } from "@library/ai";
import type { CitationType } from "@library/schema";
import {
  type ClaimSource,
  type DoubtWhy,
  doubt,
  inEnglish,
  inventedFigures,
  type Passage,
  passageOf,
} from "./claims";

/** A citation mark in a body: `[item:<id>]`, `[highlight:<id>]` or `[note:<id>]`. */
export const CITATION = /\[(item|highlight|note):([A-Za-z0-9-]+)\]/g;

/**
 * A figure in a body (decision 281): `[figure:<highlight id>]` alone on its line shows a capture
 * with its citation. It cites that highlight, and is not a sentence.
 */
export const FIGURE = /^\s*\[figure:([A-Za-z0-9-]+)\]\s*$/gm;
const FIGURE_LINE = /^\s*\[figure:([A-Za-z0-9-]+)\]\s*$/;

/** The captures a body shows as figures, in order. */
export function figuresIn(text: string): string[] {
  return [...new Set([...text.matchAll(FIGURE)].map((m) => m[1] as string))];
}

/** The most characters a page's body may hold; a longer page is split (decision 215). */
export const MAX_PAGE_CHARS = 12_000;

export interface CitationRef {
  type: CitationType;
  id: string;
}

export const refKey = (ref: CitationRef) => `${ref.type}:${ref.id}`;

export function citationsIn(text: string): CitationRef[] {
  const seen = new Set<string>();
  const refs: CitationRef[] = [];
  const marks = [
    ...[...text.matchAll(CITATION)].map(([, type, id]) => ({ type, id })),
    ...figuresIn(text).map((id) => ({ type: "highlight", id })),
  ];
  for (const { type, id } of marks) {
    const ref = { type: type as CitationType, id: id as string };
    if (seen.has(refKey(ref))) continue;
    seen.add(refKey(ref));
    refs.push(ref);
  }
  return refs;
}

/** One section of a page: the lead (heading "") or a `## ` section. */
export interface Section {
  heading: string;
  text: string;
}

export function sections(body: string): Section[] {
  const out: Section[] = [];
  let current: Section = { heading: "", text: "" };
  const lines: string[] = [];
  const flush = () => {
    current.text = lines.join("\n").trim();
    if (current.heading || current.text) out.push(current);
    lines.length = 0;
  };
  for (const line of body.split("\n")) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading && !line.startsWith("###")) {
      flush();
      current = { heading: heading[1] as string, text: "" };
    } else lines.push(line);
  }
  flush();
  return out;
}

export function joinSections(parts: Section[]): string {
  return parts
    .filter((s) => s.text.trim() || s.heading)
    .map((s) => (s.heading ? `## ${s.heading}\n\n${s.text.trim()}` : s.text.trim()))
    .join("\n\n")
    .trim();
}

const sameHeading = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Whether a body has a `## ` section with this heading ("" is the lead, which every body has). */
export function hasSection(body: string, heading: string): boolean {
  return !heading.trim() || sections(body).some((s) => sameHeading(s.heading, heading));
}

/**
 * The body with one section replaced (or added at the end when it is new, or removed when the new
 * text is empty). Every other section is kept exactly as it was.
 */
export function replaceSection(
  body: string,
  heading: string,
  text: string,
  /** A new heading for the section, in place (decision 562); the lead cannot be renamed. */
  rename?: string,
): string {
  const parts = sections(body);
  const at = parts.findIndex((s) => sameHeading(s.heading, heading));
  const next = { heading: (rename?.trim() || heading).trim(), text: text.trim() };
  if (at < 0) {
    if (!next.text) return body;
    // A page that opens with a section has no lead: a new lead goes before it, not at the end.
    return joinSections(next.heading ? [...parts, next] : [next, ...parts]);
  }
  if (!next.text) return joinSections(parts.filter((_, i) => i !== at));
  const current = parts[at]?.heading ?? next.heading;
  parts[at] = { heading: current && rename?.trim() ? rename.trim() : current, text: next.text };
  return joinSections(parts);
}

/** A sentence of a body and the sources it cites. */
export interface Sentence {
  text: string;
  refs: CitationRef[];
  /** In a block quotation (`> `), so all of it is the source's words. */
  quoted?: true;
}

const MARK_SOURCE = "\\[(?:item|highlight|note):[A-Za-z0-9-]+\\]";
/**
 * Sentence ends: terminal punctuation, maybe a closing quote, maybe citation marks, then space,
 * and a next sentence that starts like one (a capital, a digit, a quote) rather than a citation.
 */
const SENTENCE_END = new RegExp(
  `(?<=[.!?…][)"”’»]*(?:\\s*${MARK_SOURCE})*)\\s+(?!${MARK_SOURCE})(?=[\\p{Lu}\\p{N}"“‘«(*_])`,
  "u",
);

/**
 * The sentences of one line, each with the citation marks after it. The one place that says where
 * a sentence of a page ends, so that what cites each sentence and what checks it agree. An initial
 * or a short form ("A.B. Dick", "Dr. Who") ends none.
 */
export const splitSentences = (line: string): string[] =>
  joinShortForms(
    line
      .split(SENTENCE_END)
      .map((part) => part.trim())
      .filter(Boolean),
  );

/** Every sentence of a body: headings are skipped, list markers and quote markers taken off. */
export function sentencesOf(body: string): Sentence[] {
  const out: Sentence[] = [];
  for (const raw of body.split("\n")) {
    const quoted = /^\s*>/.test(raw);
    const line = raw
      .trim()
      .replace(/^(?:>\s?)+/, "")
      .replace(/^(?:[-*+]|\d+[.)])\s+/, "")
      .trim();
    if (!line || /^#{1,6}\s/.test(line) || /^(?:-{3,}|\*{3,})$/.test(line)) continue;
    if (FIGURE_LINE.test(line)) continue;
    for (const text of splitSentences(line)) {
      // A fragment with no words (a lone citation, punctuation) is not a sentence.
      if ((text.replace(CITATION, "").match(/\p{L}/gu) ?? []).length < 3) continue;
      out.push({ text, refs: citationsIn(text), ...(quoted ? { quoted } : {}) });
    }
  }
  return out;
}

/**
 * Passages a body quotes: text in quotation marks, double or single, long enough to be a quote and
 * not a name. An apostrophe is no quotation mark: a single one opens after a space or a bracket,
 * and closes before none of a word's letters.
 */
export function quotesIn(text: string): string[] {
  const quotes: string[] = [];
  for (const match of text.matchAll(/[“"«„]([^”"»“]{12,})[”"»“]/g))
    if (match[1]) quotes.push(match[1]);
  for (const match of text.matchAll(
    /(?<![\p{L}\p{N}])['‘](?![\d\s])((?:[^'‘’“”"]|['’](?=\p{L})){12,}?)['’](?![\p{L}\p{N}])/gu,
  ))
    if (match[1]) quotes.push(match[1]);
  return quotes;
}

/** What a sentence of a block quotation takes from its source, without the marks around it. */
function blockQuotesIn(text: string): string[] {
  // Who said it, on a line of its own, is not part of what was said.
  if (/^\s*[—–-]/.test(text)) return [];
  return text
    .replace(CITATION, " ")
    .split(/\[?(?:…|\.{3})\]?/)
    .map((part) => part.replace(/[*_]/g, "").replace(/^[\s“”"«»„]+|[\s“”"«»„.,;:!?]+$/gu, ""))
    .filter((part) => part.length >= 12);
}

export const normalise = (text: string) =>
  text.replace(/\s+/g, " ").replace(/[‘’]/g, "'").trim().toLowerCase();

/**
 * Whether a body reads as English (decision 231), leaving out quotes and citations, which stay in
 * their own language. A short text cannot tell, and passes.
 */
export function readsAsEnglish(body: string): boolean {
  const prose = body
    .replace(CITATION, " ")
    .replace(/[“"«„][^”"»“]*[”"»“]/g, " ")
    .replace(/^#.*$/gm, " ");
  return inEnglish(prose);
}

/**
 * Phrases that talk about the library, the owner or a source's state instead of the subject
 * (decision 561). Quotes are left out before matching, so a source may still say "the owner".
 */
const ABOUT_LIBRARY = [
  // The owner as a reader, not any owner: "the owner of a contract" passes.
  /\bthe owner (?:highlight|note|capture|saved|reads|read |is reading|has (?:read|highlighted|noted|saved|captured)|marked|asked|wants|kept)/i,
  /\bowner['’]s (?:highlights?|notes?|captures?|marks?|library|reading|own (?:highlights?|notes?|marks?))\b/i,
  // The library as the subject of a sentence; "the functions in the library" passes.
  /\b(?:what|everything|all) the library (?:holds|has|says|contains|keeps)\b/i,
  /\bthe library (?:says|holds on|has on)\b/i,
  /\b(?:sources|items|pages) in the library\b/i,
  // Reading state, as a label or said of a source; "unread messages" on an email page passes.
  /\((?:unread|being read|partly read)\b[^)]*\)/i,
  /\((?:reference|archive|stacks|done)\)\s*$/i,
  /\b(?:source|item|post|article|talk|video|report|paper|book|thread|page)s?(?: (?:is|are|was|were|has been|have been))? (?:still|left|remains?) unread\b/i,
  /\b(?:it|which|that|source|item|post|article|talk|video|report) (?:is|was|remains) unread\b/i,
  /\b(?:it|which|that) (?:is|are) being read\b/i,
  /\b(?:from|only) (?:its |the |their )?key points\b/i,
  /\bkey points (?:only|of the (?:item|source|talk|post|article|video))\b/i,
  /\b(?:a|the|this|one) saved (?:item|post|article|video|thread|tweet|piece) (?:covers|says|argues|describes|explains|shows|is about)\b/i,
  /\bthis page (?:covers|describes|collects|gathers|rests|summari[sz]es|brings)\b/i,
  /\b(?:has|have|had) (?:not |never |yet to )highlighted\b/i,
  /\bnothing (?:in it )?(?:is |was |has been )?highlighted\b/i,
  /\bknown only from (?:(?:its|the|their|a) )?(?:key points|summar(?:y|ies)|highlights?|notes?|excerpts?)\b/i,
  // The reader addressed, or spoken of as the one who keeps the library.
  /\byou(?:['’]ve| have)? (?:saved|highlighted|noted|captured|bookmarked|marked|filed|archived)\b/i,
  /\byour (?:highlights?|notes?|captures?|library|saved|reading list)\b/i,
  /\bthe reader(?: has)? (?:saved|highlighted|noted|captured|marked|filed)\b/i,
  // A summary is what the library wrote about a source, not something it says.
  /\b(?:its|the|their) (?:summary|key points?) (?:says?|states?|notes?|lists?|mentions?|claims?)\b/i,
];

const unquoted = (text: string) =>
  text.replace(CITATION, " ").replace(/[“"«„][^”"»“]*[”"»“]/g, " ");

/** Whether a sentence or heading talks about the library rather than the subject. */
export function talksAboutLibrary(text: string): boolean {
  const prose = unquoted(text);
  return ABOUT_LIBRARY.some((pattern) => pattern.test(prose));
}

/**
 * The sentences and headings of `body` (and of `summary`) that talk about the library, leaving
 * out those already in `before`, so an edit is not refused for text it did not write.
 */
export function aboutLibraryIn(body: string, before = ""): string[] {
  const key = (t: string) => unquoted(t).replace(/\s+/g, " ").trim().toLowerCase();
  const old = new Set([
    ...sentencesOf(before).map((s) => key(s.text)),
    ...headingsOf(before).map(key),
  ]);
  return [...headingsOf(body), ...sentencesOf(body).map((s) => s.text)].filter(
    (text) => talksAboutLibrary(text) && !old.has(key(text)),
  );
}

function headingsOf(body: string): string[] {
  return [...body.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => (m[1] ?? "").trim());
}

/**
 * A source, as a body is checked against it: `text` is its own words, which alone may be quoted;
 * `about` is what was written of it here (its summary and key points, decision 1830).
 */
export interface SourceText extends ClaimSource {
  ref: CitationRef;
  /** A highlight that is a capture, which may be shown as a figure. */
  capture?: boolean;
}

/** A source with the item it is or is in, as `Encyclopedia.resolve` answers it. */
export type CitedSource = SourceText & { itemId: string };

/** A sentence of a revision that code found reason to check against its sources (decision 1832). */
export interface Doubt {
  sentence: string;
  why: DoubtWhy;
  /** How many upkeep runs were handed it. */
  looked: number;
}

/** The doubts as `page_revisions.doubts` keeps them. NULL: the revision was never looked at. */
export function doubtsOf(stored: string | null | undefined): Doubt[] {
  return stored ? (JSON.parse(stored) as Doubt[]) : [];
}

/** The sentences of a body to check, with how often each was looked at before. */
export function doubtsIn(
  body: string,
  sources: Map<string, SourceText>,
  before: Doubt[] = [],
): Doubt[] {
  const looked = new Map(before.map((d) => [normalise(d.sentence), d.looked]));
  return sentencesOf(body).flatMap(({ text, refs }) => {
    const cited = refs.flatMap((ref) => sources.get(refKey(ref)) ?? []);
    const why = doubt(text, cited);
    return why ? [{ sentence: text, why, looked: looked.get(normalise(text)) ?? 0 }] : [];
  });
}

/**
 * For each place a body cites an item, in order, the passage of the item that says it. A highlight
 * or a note is its own passage and has none.
 */
export function passagesIn(
  body: string,
  sources: Map<string, SourceText>,
): Map<string, (Passage | null)[]> {
  const out = new Map<string, (Passage | null)[]>();
  for (const line of body.split("\n"))
    for (const part of splitSentences(line))
      for (const match of part.matchAll(CITATION)) {
        if (match[1] !== "item") continue;
        const key = `item:${match[2]}`;
        const source = sources.get(key);
        const list = out.get(key) ?? [];
        list.push(source ? passageOf(part, source) : null);
        out.set(key, list);
      }
  return out;
}

/** How many upkeep runs are handed a doubted sentence before it is taken as it stands. */
export const LOOKS_PER_DOUBT = 2;

/** The doubts still to be settled: what the page marks and upkeep is handed. */
export const openDoubts = (doubts: Doubt[]) => doubts.filter((d) => d.looked < LOOKS_PER_DOUBT);

export interface BodyProblems {
  /** New sentences or headings that talk about the library instead of the subject (decision 561). */
  aboutLibrary: string[];
  uncited: string[];
  unknown: string[];
  misquoted: string[];
  /** New sentences with a figure none of their sources gives (decision 1831). */
  invented: { sentence: string; figures: string[] }[];
  notEnglish: boolean;
  tooLong: boolean;
}

/**
 * What is wrong with a body, given the sources it may cite (resolved by the caller: only the
 * owner's highlights and notes on items, and items, that exist). Empty lists mean it may be
 * stored. A source page's body is written from its item's summary, which may still be in the
 * item's own language (decisions 256 and 551), so
 * the language check is the caller's to skip.
 */
export function checkBody(
  body: string,
  sources: Map<string, SourceText>,
  options: {
    english?: boolean;
    /**
     * Hold the body to what the Librarian is held to when it writes: the house style (decision 561),
     * quotes of a source's own words and figures a source gives (decisions 1830 and 1831). Off for
     * what was written before it became a page: a source page is its item's summary, and a saved
     * answer is kept as it was given.
     */
    style?: boolean;
    /** The text this revision replaces (body, title and summary), whose sentences are not held against it. */
    before?: string;
    /** The page's title and summary, checked with the body. */
    heading?: string;
  } = {},
): BodyProblems {
  const uncited: string[] = [];
  const unknown = new Set<string>();
  const misquoted: string[] = [];
  const invented: BodyProblems["invented"] = [];
  // What the page already said was checked when it was written. Should it fail a check made since,
  // it is marked on the page and upkeep is handed it; a run that changes another section is not.
  const stood = new Set(sentencesOf(options.before ?? "").map((s) => normalise(s.text)));
  for (const sentence of sentencesOf(body)) {
    if (!sentence.refs.length) {
      uncited.push(sentence.text);
      continue;
    }
    const cited = sentence.refs
      .map((ref) => {
        const source = sources.get(refKey(ref));
        if (!source) unknown.add(refKey(ref));
        return source;
      })
      .filter((s): s is SourceText => Boolean(s));
    if (stood.has(normalise(sentence.text))) continue;
    const given = options.style === false;
    const figures = given ? [] : inventedFigures(sentence.text, cited);
    if (figures.length) invented.push({ sentence: sentence.text, figures });
    for (const quote of sentence.quoted ? blockQuotesIn(sentence.text) : quotesIn(sentence.text))
      if (
        !cited.some((s) =>
          normalise(given ? `${s.text}\n${s.about ?? ""}` : s.text).includes(normalise(quote)),
        )
      )
        misquoted.push(quote);
  }
  // A figure shows a capture: it must name one of the owner's captures.
  for (const id of figuresIn(body))
    if (!sources.get(`highlight:${id}`)?.capture) unknown.add(`figure:${id}`);
  return {
    aboutLibrary:
      options.style === false
        ? []
        : aboutLibraryIn(`${options.heading ?? ""}\n\n${body}`, options.before ?? ""),
    uncited,
    unknown: [...unknown],
    misquoted,
    invented,
    notEnglish: options.english !== false && !readsAsEnglish(body),
    tooLong: body.length > MAX_PAGE_CHARS,
  };
}

export function problemCount(p: BodyProblems): number {
  return (
    p.aboutLibrary.length +
    p.uncited.length +
    p.unknown.length +
    p.misquoted.length +
    p.invented.length +
    (p.notEnglish ? 1 : 0) +
    (p.tooLong ? 1 : 0)
  );
}

/** How many sentences of one kind a refusal quotes, and how much of each. */
const TOLD = 8;
const TOLD_CHARS = 160;

/**
 * The problems as one message for the model or the API. Every sentence at fault is named, with its
 * section when the body is given: a refusal that names one of three costs two more tries, each
 * with the whole section written again.
 */
export function describeProblems(p: BodyProblems, body = ""): string {
  const parts: string[] = [];
  const split = sections(body);
  const clip = (text: string) =>
    text.length > TOLD_CHARS ? `${text.slice(0, TOLD_CHARS).trimEnd()}…` : text;
  const where = (text: string) => {
    const section = split.find((s) => s.text.includes(text));
    return section ? ` (${section.heading ? `under “${section.heading}”` : "in the lead"})` : "";
  };
  const list = (texts: string[], more: (i: number) => string = () => "") =>
    `${texts
      .slice(0, TOLD)
      .map((text, i) => `"${clip(text)}"${where(text)}${more(i)}`)
      .join(", ")}${texts.length > TOLD ? ` and ${texts.length - TOLD} more` : ""}`;
  const s = (n: number) => (n === 1 ? "" : "s");
  if (p.aboutLibrary.length)
    parts.push(
      `${p.aboutLibrary.length} sentence${s(p.aboutLibrary.length)} or heading${s(p.aboutLibrary.length)} talk about the library, the owner or a source's reading state instead of the subject (house style: no "the owner", "you saved", "unread", "key points", "saved post", "in the library"; citations already show the source): ${list(p.aboutLibrary)}`,
    );
  if (p.uncited.length)
    parts.push(
      `${p.uncited.length} sentence${s(p.uncited.length)} cite nothing (every sentence needs [highlight:<id>], [note:<id>] or [item:<id>] from the material you were given): ${list(p.uncited)}`,
    );
  if (p.unknown.length)
    parts.push(
      `these citations name nothing you may cite (only the owner's highlights, their notes on items and highlights, and items in the library; a figure only the owner's captures): ${p.unknown.slice(0, TOLD).join(", ")}`,
    );
  if (p.misquoted.length)
    parts.push(
      `these quotes are not word for word in the sources they cite (quote in the source's own language, exactly; key points and summaries restate a source and are never quoted, so take the quotation marks off): ${list(p.misquoted)}`,
    );
  if (p.invented.length)
    parts.push(
      `these sentences give a figure none of their sources gives (cite the source that gives it, as it gives it, or take the figure out): ${list(
        p.invented.map((i) => i.sentence),
        (i) => `: ${p.invented[i]?.figures.join(", ")}`,
      )}`,
    );
  if (p.notEnglish)
    parts.push("the page is not written in English (only quotes stay in their own language)");
  if (p.tooLong)
    parts.push(
      `the page would pass ${MAX_PAGE_CHARS} characters: split it with split_page instead`,
    );
  return parts.join("; ");
}

/**
 * The body without the given sources (decision 224): their citation marks are taken out, and a
 * sentence left with no citation is dropped, as is a section left empty.
 */
export function withoutSources(body: string, gone: Set<string>): string {
  const out: Section[] = [];
  for (const section of sections(body)) {
    const lines: string[] = [];
    for (const raw of section.text.split("\n")) {
      const marker = /^(\s*(?:[-*+]|\d+[.)]|>)\s+)/.exec(raw)?.[1] ?? "";
      const line = raw.slice(marker.length);
      if (!line.trim()) {
        lines.push("");
        continue;
      }
      const kept: string[] = [];
      for (const part of splitSentences(line)) {
        const refs = citationsIn(part);
        const remaining = refs.filter((r) => !gone.has(refKey(r)));
        if (refs.length && !remaining.length) continue;
        kept.push(
          part
            .replace(CITATION, (mark, type: string, id: string) =>
              gone.has(`${type}:${id}`) ? "" : mark,
            )
            .replace(/[ \t]+([.,;:!?])/g, "$1")
            .replace(/[ \t]{2,}/g, " ")
            .trim(),
        );
      }
      if (kept.length) lines.push(`${marker}${kept.join(" ")}`);
    }
    const text = lines
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (text && sentencesOf(text).length) out.push({ heading: section.heading, text });
  }
  return joinSections(out);
}

/**
 * A body as plain words, for an excerpt (#499): no citation marks, no figure lines and no Markdown
 * marks. Headings are left out with `headings: false`, kept as words otherwise.
 */
export function plainWords(body: string, headings = true): string {
  return (
    body
      .split("\n")
      .filter((line) => !FIGURE_LINE.test(line))
      .filter((line) => headings || !/^\s*#{1,6}\s/.test(line))
      .map((line) =>
        line
          .replace(/^\s*#{1,6}\s+/, "")
          .replace(/^\s*>\s?/, "")
          .replace(/^\s*(?:[-*+]|\d+\.)\s+/, ""),
      )
      .join("\n")
      .replace(CITATION, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      // Only paired marks: a lone `*` or `__` (2 * 3, snake__case) is a word's own.
      .replace(/(?<![\w*])\*\*(?=\S)([^\n]*?\S)\*\*(?![\w*])/g, "$1")
      .replace(/(?<![\w_])__(?=\S)([^\n]*?\S)__(?![\w_])/g, "$1")
      .replace(/(?<![\w*])\*(?=\S)([^*\n]*?\S)\*(?![\w*])/g, "$1")
      .replace(/`([^`\n]+)`/g, "$1")
      .replace(/[ \t]+([.,;:!?])/g, "$1")
  );
}
