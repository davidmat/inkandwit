/**
 * A page cut down to what a recipe can be written from: its elements with the attributes a
 * selector or an entry uses, and the start of each text. Long lists are shortened to their first
 * rows, so a listing of hundreds of articles costs a model no more than one of ten.
 */
import { pageDocument, type XmlElement } from "../feed/parse";
import { oneLine, truncate } from "../text";

/** Characters of an outline at most. */
export const OUTLINE_LIMIT = 40_000;
/** Rows kept of a run of elements that look alike. */
const ALIKE = 6;
const TEXT = 80;
const ATTRIBUTE = 160;
const MAX_DEPTH = 40;
const ATTRIBUTES = ["id", "class", "href", "datetime", "role", "itemprop", "data-testid"];
const DROPPED = new Set(
  "script style svg noscript template iframe link meta head img picture source video audio canvas form input button select textarea option path br hr".split(
    " ",
  ),
);

interface Node extends XmlElement {
  nodeType: number;
  childNodes: Iterable<Node>;
}

export function pageOutline(html: string, limit = OUTLINE_LIMIT): string {
  const document = pageDocument(html);
  const [body] = document.querySelectorAll("body");
  const lines: string[] = [];
  let length = 0;
  const add = (line: string) => {
    if (length + line.length > limit) return false;
    lines.push(line);
    length += line.length + 1;
    return true;
  };

  const walk = (element: Node, depth: number): boolean => {
    let run = "";
    let alike = 0;
    for (const child of element.childNodes) {
      if (child.nodeType === 3) {
        const text = oneLine(child.textContent);
        if (text && !add(`${" ".repeat(depth)}${truncate(text, TEXT)}`)) return false;
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = child.tagName.toLowerCase();
      if (DROPPED.has(tag)) continue;
      const looks = `${tag}.${child.getAttribute("class") ?? ""}`;
      alike = looks === run ? alike + 1 : 1;
      run = looks;
      if (alike > ALIKE) {
        if (alike === ALIKE + 1 && !add(`${" ".repeat(depth)}<!-- more like it -->`)) return false;
        continue;
      }
      if (!add(`${" ".repeat(depth)}${openTag(tag, child)}`)) return false;
      if (depth < MAX_DEPTH && !walk(child, depth + 1)) return false;
    }
    return true;
  };

  if (body) walk(body as Node, 0);
  return lines.join("\n");
}

function openTag(tag: string, element: XmlElement): string {
  const attributes = ATTRIBUTES.flatMap((name) => {
    const value = oneLine(element.getAttribute(name));
    return value ? [` ${name}="${truncate(value, ATTRIBUTE).replace(/"/g, "&quot;")}"`] : [];
  });
  return `<${tag}${attributes.join("")}>`;
}
