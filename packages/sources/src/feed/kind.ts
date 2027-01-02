/**
 * Full, excerpt or none (docs/periodicals-reader.md, "Full or excerpt"; decision 440): whether
 * an entry's feed version is the whole piece, an opening that leads to its page, or nothing to
 * read. It decides, for a source whose content setting is `auto`, whether an entry opens as the
 * feed sent it or as its page. The rule is measured on the feed corpus, where every entry is
 * labelled by hand, and must class at least 90% of them like their label (decision 446).
 */
import { enclosureKind } from "@library/schema/enclosures";
import type { ContentKind } from "../connector";

/** What the rule reads of an entry. */
export interface Classed {
  title: string | null;
  /** Plain text: the full content, else the summary. */
  content: string | null;
  summary: string | null;
  html: string | null;
  fullContent: boolean;
  enclosures: { url: string; type: string | null }[];
}

/** A summary shorter than this, in at most two plain paragraphs, is an opening. */
const SUMMARY_WORDS = 90;
/** Full content shorter than this, in one paragraph, is a teaser. */
const TEASER_WORDS = 50;
/** Entries of a feed whose lengths stay within this ratio were cut to a set length. */
const UNIFORM_RATIO = 1.35;

/** Words that end a teaser: an ellipsis, or a link on to the page. */
const TRUNCATED = [
  /\b(?:read the full (?:story|article|post)|read full (?:story|article|post)|continue reading|keep reading)\b[^.!?\n]{0,40}[.!?»→›]?\s*(?:comments)?$/iu,
  /\b(?:are|is) best (?:seen|viewed|read) on the (?:website|site|web)\.?$/iu,
  /(?:^|\n)\s*source\s*$/iu,
];
/** An ellipsis at the end, unless it shortens an address. */
const ELLIPSIS = /(\S*)\s*(?:…|\.\.\.|\[…\]|\[\.\.\.\]|\[&hellip;\])\s*\)?$/u;
const APPEARED_FIRST = /\bthe post\b[\s\S]{1,300}\bappeared first on\b[\s\S]{1,200}$/i;
/** Aggregators' entries: links and counts, nothing to read. */
const LINK_ONLY = /^(?:comments?|discuss(?:ion)?|link)$|\bcomments url:/i;

/** Classes every entry of a feed: the feed's other entries show whether they were cut. */
export function classify(entries: Classed[]): ContentKind[] {
  const uniform = cutToLength(entries);
  return entries.map((entry) => contentKind(entry, uniform));
}

export function contentKind(entry: Classed, uniform = false): ContentKind {
  const html = entry.html ?? "";
  const text = (entry.content ?? entry.summary ?? "").trim();
  const words = countWords(text);
  const image = /<img\b/i.test(html);
  // A post without a title (a social or micro-blog post) is whole however short.
  if (!entry.title && words > 0) return "full";
  // Audio or video is the piece; the text, if there is any, is its notes.
  if (entry.enclosures.some(isMedia)) return "full";
  if (!image && (words === 0 || LINK_ONLY.test(text))) return "none";
  if (!image && words <= 4 && !/[.!?…]$/u.test(text)) return "none";
  const paragraphs = paragraphCount(html, text);
  if (endsTruncated(text, paragraphs)) return "excerpt";
  if (uniform) return "excerpt";
  const structured = /<(?:h[1-6]|ul|ol|pre|table|blockquote)\b/i.test(html);
  if (!entry.fullContent && words < SUMMARY_WORDS && paragraphs <= 2 && !structured && !image)
    return "excerpt";
  const textParagraphs = text.split(/\n{2,}/).filter((p) => p.trim()).length;
  if (entry.fullContent && words < TEASER_WORDS && textParagraphs <= 1 && !structured)
    return "excerpt";
  return "full";
}

/**
 * Whether a feed cuts every entry to about the same length (a feed of 70-word openings): at
 * least four entries with titles, whose lengths stay within a narrow ratio.
 */
function cutToLength(entries: Classed[]): boolean {
  const counts = entries
    .filter((e) => e.title && !e.enclosures.some(isMedia))
    .map((e) => countWords((e.content ?? e.summary ?? "").trim()))
    .filter((n) => n > 0)
    .sort((a, b) => a - b);
  if (counts.length < 4 || counts.length < entries.length / 2) return false;
  const low = counts[0] ?? 0;
  const high = counts[counts.length - 1] ?? 0;
  const median = counts[Math.floor(counts.length / 2)] ?? 0;
  return median >= 40 && median <= 300 && high / low <= UNIFORM_RATIO;
}

function isMedia(enclosure: { url: string; type: string | null }): boolean {
  return (
    /^(?:audio|video)$/.test(enclosureKind(enclosure)) ||
    /^https?:\/\/(?:www\.)?youtube\.com\/(?:v|embed|watch)\b/.test(enclosure.url)
  );
}

function endsTruncated(text: string, paragraphs: number): boolean {
  const tail = text.slice(-300).trim();
  if (TRUNCATED.some((pattern) => pattern.test(tail))) return true;
  const cut = ELLIPSIS.exec(tail);
  if (cut && !/[/.]\w/.test(cut[1] ?? "")) return true;
  return paragraphs <= 2 && APPEARED_FIRST.test(tail);
}

function paragraphCount(html: string, text: string): number {
  const tags = html.match(/<p\b/gi)?.length ?? 0;
  return Math.max(tags, text.split(/\n{2,}/).filter((p) => p.trim()).length);
}

export function countWords(text: string): number {
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}
