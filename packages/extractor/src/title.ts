import type { Block } from "@library/schema";
import { inlineText } from "@library/schema";

/** What sites put between a page's title and their own name; a colon needs no space before it. */
const BETWEEN = /(\s+(?:\||-{1,2}|–|—|•|·|::?|»|«)\s+|:\s+)/;

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Words to compare by: neither case, punctuation nor spacing tells two names apart. */
const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** The parts of a page's `<title>`, between the marks that set a site's name off. */
function parts(title: string): string[] {
  return title
    .split(BETWEEN)
    .filter((_, at) => at % 2 === 0)
    .map(oneLine)
    .filter(Boolean);
}

/** A title without the site's name in front of it or behind it, and on one line. */
export function withoutSite(title: string, sites: string[]): string {
  const names = new Set(sites.map(plain).filter(Boolean));
  const pieces = oneLine(title).split(BETWEEN);
  const isSite = (piece: string | undefined) => piece !== undefined && names.has(plain(piece));
  while (pieces.length > 2 && isSite(pieces.at(-1))) pieces.splice(-2);
  while (pieces.length > 2 && isSite(pieces[0])) pieces.splice(0, 2);
  return oneLine(pieces.join(""));
}

/** The names a page gives for its site. */
export function siteNames(document: Document): string[] {
  return ['meta[property="og:site_name"]', 'meta[name="application-name"]'].flatMap(
    (selector) => document.querySelector(selector)?.getAttribute("content")?.trim() || [],
  );
}

/** A heading's text without its permalink mark ("First Steps¶"). */
function headingText(heading: Element): string {
  const clone = heading.cloneNode(true) as Element;
  for (const link of Array.from(
    clone.querySelectorAll("a.headerlink, a.anchor, .anchor-link, a.header-anchor"),
  ))
    link.remove();
  return oneLine(clone.textContent ?? "")
    .replace(/\s*[¶§#🔗]$/u, "")
    .trim();
}

/** A heading that holds the whole of `<title>` and more is the title too, up to this length. */
const MAX_HEADING = 200;

/** The title as the page itself shows it, which `<title>` confirms; null when it shows none. */
export function shownTitle(document: Document, sites: string[]): string | null {
  const pageTitle = oneLine(document.querySelector("title")?.textContent ?? "");
  const lower = pageTitle.toLowerCase();
  const inTitle = (text: string) => text.length > 0 && lower.includes(text.toLowerCase());
  const names = new Set(sites.map(plain));
  const texts = (selector: string) =>
    Array.from(document.querySelectorAll(selector)).map(headingText);
  const named = parts(pageTitle);

  const h1 = Array.from(document.querySelectorAll("h1"))
    .map((el) => ({ el, text: headingText(el) }))
    .filter(({ text }) => inTitle(text))
    .sort((a, b) => b.text.length - a.text.length);
  const own = h1.find(({ text }) => !names.has(plain(text))) ?? h1[0];
  // A blog that keeps <h1> for its own name sets the post's title as an <h2>: the one that is the
  // whole of what <title> begins with.
  const first = named.length > 1 ? plain(named[0] as string) : "";
  if (own && (names.has(plain(own.text)) || !own.el.closest("main, article"))) {
    const post = plain(own.text) !== first && texts("h2").find((text) => plain(text) === first);
    if (first && post) return post;
  }
  if (own) return own.text;
  const h2 = texts("h2").find(
    (text) =>
      inTitle(text) &&
      !names.has(plain(text)) &&
      (text.length * 2 >= pageTitle.length || plain(text) === first),
  );
  if (h2) return h2;
  // Some pages show their title as an image: its alt text is the title.
  const picture = Array.from(document.querySelectorAll("img[alt]"))
    .map((img) => (img.getAttribute("alt") ?? "").trim())
    .find((alt) => alt.length > 0 && alt.toLowerCase() === lower);
  if (picture) return picture;
  // <title> may be the shorter of the two ("Regular Expression Matching Can Be Simple And Fast").
  return (
    texts("h1").find(
      (text) =>
        named.length === 1 &&
        pageTitle.includes(" ") &&
        text.length <= MAX_HEADING &&
        text.toLowerCase().includes(lower),
    ) ?? null
  );
}

const MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const DATE_BEHIND = new RegExp(
  `[\\s,|·•–—-]*(?:\\b(?:on|updated|published)\\s+)?(?:\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH},?\\s+\\d{4}|${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}|\\d{4}-\\d{2}-\\d{2})$`,
  "i",
);

/**
 * An author's name without the date a byline runs on with, the sites listed beside people, and
 * what is no name at all ("Season 10"); null when nothing is left.
 */
export function authorName(author: string | null | undefined): string | null {
  const names = oneLine(author ?? "")
    .replace(DATE_BEHIND, "")
    .split(/,\s+/)
    .filter(
      (name) => !/^(?:[\w-]+\.)+[a-z]{2,}$|^(?:season|episode|part|chapter)\s+\d+$/i.test(name),
    );
  return names.join(", ") || null;
}

/**
 * Canonical content starts with the article's title as a heading. Defuddle removes a first heading
 * that repeats the title, and some pages show the title only in <title>, so it is put back here.
 */
export function ensureTitle(blocks: Block[], title: string | null): Block[] {
  if (!title) return blocks;
  // The title is there when the article opens with it, or has it as its first top heading. A
  // section heading further down that repeats the title does not count.
  const first =
    blocks[0]?.type === "heading"
      ? blocks[0]
      : blocks.find((b) => b.type === "heading" && b.level === 1);
  if (first?.type === "heading") {
    const shown = inlineText(first.content);
    // "What Is Ownership?" is the title already, whatever <title> puts behind it.
    // So it is where the heading puts more before it ("3.6 Git Branching - Rebasing").
    const has = (texts: string[], text: string) =>
      plain(text) !== "" && texts.some((one) => plain(one) === plain(text));
    if (has([title, ...parts(title)], shown) || has(parts(shown), title)) return blocks;
  }
  // The page may show it under lines of its own (a podcast's name), before its first sentence:
  // then it moves up, and does not stand there twice.
  const text = blocks.findIndex(
    (block) => block.type === "paragraph" && inlineText(block.content).split(/\s+/).length >= 8,
  );
  const again = blocks.findIndex(
    (block, at) =>
      at < (text < 0 ? blocks.length : text) &&
      block.type === "heading" &&
      plain(inlineText(block.content)) === plain(title),
  );
  const rest = again < 0 ? blocks : blocks.filter((_, at) => at !== again);
  return [{ type: "heading", level: 1, content: [{ text: title }] }, ...rest];
}
