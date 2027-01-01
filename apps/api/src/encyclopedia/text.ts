/**
 * The text rules of a generated page, without the database: how a body is split into sections and
 * sentences, the citations each sentence carries, and the checks a body must pass before it is
 * stored (decision 214: every sentence cites; decision 231: English, quotes in their own
 * language). Kept pure so the same rules run in tests, in the tools and in the API.
 */
import { joinShortForms } from "@library/ai";
import type { CitationType } from "@library/schema";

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
    const line = raw
      .trim()
      .replace(/^(?:[-*+]|\d+[.)]|>)\s+/, "")
      .trim();
    if (!line || /^#{1,6}\s/.test(line) || /^(?:-{3,}|\*{3,})$/.test(line)) continue;
    if (FIGURE_LINE.test(line)) continue;
    for (const text of splitSentences(line)) {
      // A fragment with no words (a lone citation, punctuation) is not a sentence.
      if ((text.replace(CITATION, "").match(/\p{L}/gu) ?? []).length < 3) continue;
      out.push({ text, refs: citationsIn(text) });
    }
  }
  return out;
}

/** Passages a body quotes: text in quotation marks, long enough to be a quote, not a name. */
export function quotesIn(text: string): string[] {
  const quotes: string[] = [];
  for (const match of text.matchAll(/[“"«„]([^”"»“]{12,})[”"»“]/g))
    if (match[1]) quotes.push(match[1]);
  return quotes;
}

export const normalise = (text: string) =>
  text.replace(/\s+/g, " ").replace(/[‘’]/g, "'").trim().toLowerCase();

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

/**
 * Whether a body reads as English (decision 231), leaving out quotes and citations, which stay in
 * their own language. A short text cannot tell, and passes.
 */
export function readsAsEnglish(body: string): boolean {
  const prose = body
    .replace(CITATION, " ")
    .replace(/[“"«„][^”"»“]*[”"»“]/g, " ")
    .replace(/^#.*$/gm, " ");
  const words = (prose.toLowerCase().match(/\p{L}+/gu) ?? []) as string[];
  if (words.length < 20) return true;
  let english = 0;
  let other = 0;
  for (const word of words) {
    if (ENGLISH.has(word)) english++;
    else if (OTHER.has(word)) other++;
  }
  return english >= other;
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
  /\b(?:still|left|remains?) unread\b/i,
  /\b(?:it|which|that|source|item|post|article|talk|video|report) (?:is|was|remains) unread\b/i,
  /\b(?:it|which|that) (?:is|are) being read\b/i,
  /\b(?:from|only) (?:its |the |their )?key points\b/i,
  /\bkey points (?:only|of the (?:item|source|talk|post|article|video))\b/i,
  /\b(?:a|the|this|one) saved (?:item|post|article|video|thread|tweet|piece) (?:covers|says|argues|describes|explains|shows|is about)\b/i,
  /\bthis page (?:covers|describes|collects|gathers|rests|summari[sz]es|brings)\b/i,
  /\b(?:has|have|had) (?:not |never |yet to )highlighted\b/i,
  /\bnothing (?:in it )?(?:is |was |has been )?highlighted\b/i,
  /\bknown only from\b/i,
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

/** A source's text, as the body's quotes are checked against it. */
export interface SourceText {
  ref: CitationRef;
  text: string;
  /** A highlight that is a capture, which may be shown as a figure. */
  capture?: boolean;
}

export interface BodyProblems {
  /** New sentences or headings that talk about the library instead of the subject (decision 561). */
  aboutLibrary: string[];
  uncited: string[];
  unknown: string[];
  misquoted: string[];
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
    /** Check the house style (decision 561); off for source pages, written from the item. */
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
    for (const quote of quotesIn(sentence.text))
      if (!cited.some((s) => normalise(s.text).includes(normalise(quote)))) misquoted.push(quote);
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
    (p.notEnglish ? 1 : 0) +
    (p.tooLong ? 1 : 0)
  );
}

/** The problems as one message for the model or the API. */
export function describeProblems(p: BodyProblems): string {
  const parts: string[] = [];
  if (p.aboutLibrary.length)
    parts.push(
      `${p.aboutLibrary.length} sentence${p.aboutLibrary.length === 1 ? "" : "s"} or heading${p.aboutLibrary.length === 1 ? "" : "s"} talk about the library, the owner or a source's reading state instead of the subject (house style: no "the owner", "unread", "key points", "saved post", "in the library"; citations already show the source), such as: "${p.aboutLibrary[0]?.slice(0, 160)}"`,
    );
  if (p.uncited.length)
    parts.push(
      `${p.uncited.length} sentence${p.uncited.length === 1 ? "" : "s"} cite nothing (every sentence needs [highlight:<id>], [note:<id>] or [item:<id>] from the material you were given), such as: "${p.uncited[0]?.slice(0, 160)}"`,
    );
  if (p.unknown.length)
    parts.push(
      `these citations name nothing you may cite (only the owner's highlights, their notes on items and highlights, and items in the library; a figure only the owner's captures): ${p.unknown.slice(0, 5).join(", ")}`,
    );
  if (p.misquoted.length)
    parts.push(
      `these quotes are not word for word in the sources they cite (quote in the source's own language, exactly): "${p.misquoted[0]?.slice(0, 120)}"`,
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
