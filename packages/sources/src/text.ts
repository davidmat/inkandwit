/** Plain text out of the HTML that feeds carry. */
import { decodeHTML } from "entities";

/** The five entities XML itself defines: a parser has already decoded these. */
const XML_ENTITIES = new Set(["amp", "lt", "gt", "quot", "apos"]);

/**
 * Decodes the HTML entities an XML parser leaves alone (`&nbsp;`, `&eacute;`): feeds use them
 * without declaring them.
 */
export function decodeLeftovers(text: string): string {
  return text.replace(/&([a-z][a-z0-9]*);/gi, (match, name: string) =>
    XML_ENTITIES.has(name.toLowerCase()) ? match : decodeHTML(match),
  );
}

/** Collapses runs of spaces and keeps paragraph breaks. */
export function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** One line of text: titles and names. */
export function oneLine(text: string | null | undefined): string | null {
  if (!text) return null;
  const line = decodeLeftovers(text).replace(/\s+/g, " ").trim();
  return line || null;
}

/** What an element of these holds is never text to read. */
const UNSHOWN = ["script", "style", "template", "noscript"] as const;
const UNSHOWN_OPENING = /<!--|<(script|style|template|noscript)\b/gi;

/**
 * An HTML fragment without its comments, scripts, styles and templates. Read once from start to
 * end: a closing is looked for only ahead of its opening, and one that is missing is looked for
 * once, so the time rests on the length alone (#1150). What is opened and never closed stays.
 */
function withoutUnshown(html: string): string {
  let shown = "";
  let from = 0;
  const unclosed = new Set<string>();
  const closings = Object.fromEntries(
    UNSHOWN.map((tag) => [tag, new RegExp(`</${tag}\\s*>`, "gi")]),
  );
  UNSHOWN_OPENING.lastIndex = 0;
  for (let open = UNSHOWN_OPENING.exec(html); open; open = UNSHOWN_OPENING.exec(html)) {
    const tag = open[1]?.toLowerCase() ?? "";
    if (unclosed.has(tag)) continue;
    let end = -1;
    const closing = closings[tag];
    if (closing) {
      closing.lastIndex = open.index + open[0].length;
      if (closing.test(html)) end = closing.lastIndex;
    } else {
      const at = html.indexOf("-->", open.index + 4);
      if (at >= 0) end = at + 3;
    }
    if (end < 0) {
      unclosed.add(tag);
      continue;
    }
    shown += `${html.slice(from, open.index)} `;
    from = end;
    UNSHOWN_OPENING.lastIndex = end;
  }
  return shown + html.slice(from);
}

/** The text of an HTML fragment, with paragraphs on their own lines. */
export function htmlToText(html: string): string {
  const shown = withoutUnshown(html);
  // No tag ends after the last ">", so a "<" there is not asked to look for one.
  const end = shown.lastIndexOf(">") + 1;
  return tidy(decodeHTML(shown.slice(0, end).replace(/<[^>]*>/g, tagAsText) + shown.slice(end)));
}

const BLOCK_TAG =
  /^<\/?(?:p|div|li|ul|ol|h[1-6]|blockquote|pre|tr|table|section|article|figure|figcaption|hr)\b/i;

/** What a tag is in plain text: a line break, the edge of a paragraph, or nothing. */
function tagAsText(tag: string): string {
  if (/^<br\b/i.test(tag)) return "\n";
  return BLOCK_TAG.test(tag) ? "\n\n" : "";
}

/** An entry's HTML is cut at a block's end past this; the API turns it into blocks. */
export const HTML_CHARS = 1_000_000;

/**
 * HTML up to `HTML_CHARS`, cut after the last closing tag of a block before the limit, so a
 * huge or hostile entry never reaches the API whole. Nothing when no block ends before it.
 */
export function boundHtml(html: string): string | null {
  if (html.length <= HTML_CHARS) return html;
  const head = html.slice(0, HTML_CHARS);
  let end = -1;
  for (const match of head.matchAll(
    /<\/(?:p|div|section|article|li|ul|ol|pre|blockquote|table|figure|h[1-6])\s*>/gi,
  ))
    end = match.index + match[0].length;
  return end > 0 ? head.slice(0, end) : null;
}

/** Plain text as HTML: blank lines separate paragraphs, single line breaks stay. */
export function textToHtml(text: string): string {
  const escaped = (value: string) =>
    value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return tidy(text)
    .split(/\n{2,}/)
    .filter((p) => p.trim())
    .map((p) => `<p>${escaped(p).replace(/\n/g, "<br>")}</p>`)
    .join("\n");
}

/** At most `max` characters, cut at a word where there is one. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * A short, stable hash of a string (FNV-1a, 64 bits as hex), for keys built from content. Counted
 * in two halves of 32 bits: with one big integer a large feed took a second of every check.
 */
export function hashText(text: string): string {
  let high = 0xcbf29ce4;
  let low = 0x84222325;
  for (let i = 0; i < text.length; i++) {
    low = (low ^ text.charCodeAt(i)) >>> 0;
    // Times the prime, 2^40 + 0x1b3.
    const product = low * 0x1b3;
    high = (high * 0x1b3 + Math.floor(product / 0x100000000) + low * 0x100) % 0x100000000;
    low = product >>> 0;
  }
  return high.toString(16).padStart(8, "0") + low.toString(16).padStart(8, "0");
}

const FORMATTING =
  /<\/?(?:a|abbr|b|big|br|cite|code|em|font|i|mark|q|s|small|span|strong|sub|sup|u|wbr)(?:\s[^<>]*)?\/?>/gi;

/**
 * A title as one line. RSS does not say whether a title is text or markup, so feeds write both:
 * entities written twice are decoded once more, and the tags that only dress a few words go, while
 * a title about `<video>` keeps its word.
 */
export function titleLine(text: string | null | undefined): string | null {
  if (!text) return null;
  const line = text.replace(FORMATTING, (tag) => (/^<br/i.test(tag) ? " " : ""));
  return oneLine(
    /&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/i.test(line)
      ? decodeHTML(line).replace(FORMATTING, "")
      : line,
  );
}
