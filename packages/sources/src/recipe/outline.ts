/**
 * A page cut down to what a recipe can be written from: its elements with the attributes a
 * selector or an entry uses, and the start of each text. Long lists are shortened to their first
 * rows, so a listing of hundreds of articles costs a model no more than one of ten.
 */
import { pageDocument, type XmlElement } from "../feed/parse";
import { oneLine, truncate } from "../text";

/** Characters of an outline at most. */
export const OUTLINE_LIMIT = 40_000;
const ATTRIBUTE = 160;
const MAX_DEPTH = 40;
const ATTRIBUTES = ["id", "class", "href", "datetime", "role", "itemprop", "data-testid"];
const DROPPED = new Set(
  "script style svg noscript template iframe link meta head img picture source video audio canvas form input button select textarea option path br hr".split(
    " ",
  ),
);

/**
 * How much of a page is kept, the fullest first: the first of these that fits is the outline.
 * `alike` is the rows kept of elements that look alike, in a run or (`apart`) anywhere under one
 * parent, as the paragraphs and samples of an article shown whole; `text` the characters of a text;
 * and `chrome` whether the site's own header, menus and footer stay, which on some sites are
 * longer than an outline may be and come before the first entry.
 */
const CUTS = [
  { alike: 6, apart: false, text: 80, chrome: true },
  { alike: 4, apart: false, text: 60, chrome: false },
  { alike: 3, apart: true, text: 40, chrome: false },
];
type Cut = (typeof CUTS)[number];
const CHROME_ROLES = new Set(["navigation", "banner", "contentinfo"]);
/** In one of these a header or footer is an entry's or the list's, not the site's. */
const CONTENT = new Set(["main", "article", "section", "li"]);

interface Node extends XmlElement {
  nodeType: number;
  childNodes: Iterable<Node>;
}

export function pageOutline(html: string, limit = OUTLINE_LIMIT): string {
  const document = pageDocument(html);
  const [body] = document.querySelectorAll("body");
  // A page may leave its <body> tag out, and the parser does not add one.
  const root = (body ?? document) as unknown as Node;
  let outline = "";
  for (const cut of CUTS) {
    const drawn = draw(root, cut, limit);
    outline = drawn.outline;
    if (drawn.whole) break;
  }
  return outline;
}

function draw(root: Node, cut: Cut, limit: number): { outline: string; whole: boolean } {
  const lines: string[] = [];
  let length = 0;
  const add = (line: string) => {
    if (length + line.length > limit) return false;
    lines.push(line);
    length += line.length + 1;
    return true;
  };

  const walk = (element: Node, depth: number, inContent: boolean): boolean => {
    let run = "";
    const seen = new Map<string, number>();
    const indent = " ".repeat(depth);
    // The parser splits a text at each character reference ("There&#39;s"), so a text is gathered.
    let words = "";
    const say = () => {
      const text = oneLine(words);
      words = "";
      return !text || add(`${indent}${truncate(text, cut.text)}`);
    };
    for (const child of element.childNodes) {
      if (child.nodeType === 3) {
        words += child.textContent ?? "";
        continue;
      }
      if (child.nodeType !== 1) continue;
      if (!say()) return false;
      const tag = child.tagName.toLowerCase();
      if (DROPPED.has(tag)) continue;
      if (!cut.chrome && isChrome(tag, child, inContent)) {
        if (!add(`${indent}<!-- the site's ${tag} -->`)) return false;
        continue;
      }
      const looks = `${tag}.${child.getAttribute("class") ?? ""}`;
      const alike = (looks === run || cut.apart ? (seen.get(looks) ?? 0) : 0) + 1;
      seen.set(looks, alike);
      run = looks;
      if (alike > cut.alike) {
        if (alike === cut.alike + 1 && !add(`${indent}<!-- more like it -->`)) return false;
        continue;
      }
      if (!add(`${indent}${openTag(tag, child)}`)) return false;
      if (depth < MAX_DEPTH && !walk(child, depth + 1, inContent || CONTENT.has(tag))) return false;
    }
    return say();
  };

  const whole = walk(root, 0, false);
  return { outline: lines.join("\n"), whole };
}

/** The site's own header, menu or footer. */
function isChrome(tag: string, element: XmlElement, inContent: boolean): boolean {
  return (
    tag === "nav" ||
    CHROME_ROLES.has(element.getAttribute("role") ?? "") ||
    ((tag === "header" || tag === "footer") && !inContent)
  );
}

function openTag(tag: string, element: XmlElement): string {
  const attributes = ATTRIBUTES.flatMap((name) => {
    const value = oneLine(element.getAttribute(name));
    return value ? [` ${name}="${truncate(value, ATTRIBUTE).replace(/"/g, "&quot;")}"`] : [];
  });
  return `<${tag}${attributes.join("")}>`;
}
