/**
 * A feed's XML as a small tree (decision 1620). The parser is htmlparser2, which linkedom stands
 * on too: in XML mode it recovers from undeclared entities, stray ampersands and tags nobody
 * closed. What is kept of a feed is its elements, their attributes and their text, one string for
 * each run of it, so the memory a feed takes follows its length: linkedom makes an object of every
 * entity, and a feed of entities took more than a Worker has.
 */
import { Parser } from "htmlparser2";

export interface FeedElement {
  /** The name without its namespace, or with the prefix it usually has (`media:content`). */
  name: string;
  /** The same as written, for markup that is an entry's content (`linearGradient`). */
  written: string;
  attributes: Record<string, string>;
  content: (string | FeedElement)[];
}

/** No feed nests its elements like this; one that closes none of its entries does, in time. */
export const MAX_DEPTH = 10_000;
/** Characters given to the parser at a time: between two it can be stopped. */
export const PART = 64 * 1024;

/** Namespaces by the prefix feeds usually give them, whatever one of them is called here. */
const PREFIXES: [RegExp, string][] = [
  [/^https?:\/\/(?:www\.w3\.org\/2005\/atom|purl\.org\/atom\/ns#?)/, ""],
  [/^https?:\/\/(?:purl\.org\/rss\/1\.0\/?$|www\.w3\.org\/1999\/xhtml)/, ""],
  [/^https?:\/\/purl\.org\/rss\/1\.0\/modules\/content/, "content"],
  [/^https?:\/\/purl\.org\/dc\/elements/, "dc"],
  [/^https?:\/\/purl\.org\/dc\/terms/, "dcterms"],
  [/^https?:\/\/search\.yahoo\.com\/mrss/, "media"],
  [/^https?:\/\/www\.itunes\.com\/dtds\/podcast/, "itunes"],
  [/^https?:\/\/(?:podcastindex\.org\/namespace|github\.com\/podcastindex-org)/, "podcast"],
  [/^https?:\/\/www\.w3\.org\/1999\/02\/22-rdf-syntax-ns/, "rdf"],
];

/**
 * Reads XML into a tree under one root without a name. A feed whose elements nest deeper than
 * `MAX_DEPTH` is read up to there, as one that did not arrive whole: what opening an element costs
 * the parser grows with the elements around it (#1150).
 */
export function readXml(markup: string): FeedElement {
  const top: FeedElement = { name: "", written: "", attributes: {}, content: [] };
  const open = [top];
  const prefixes = new Map([
    ["atom", ""],
    ["xhtml", ""],
  ]);
  let stopped = false;
  const parser = new Parser(
    {
      onopentag(tag, attributes) {
        if (stopped) return;
        if (open.length > MAX_DEPTH) {
          stopped = true;
          return;
        }
        for (const attribute in attributes)
          if (attribute.startsWith("xmlns:")) {
            const space = (attributes[attribute] ?? "").trim().toLowerCase();
            const usual = PREFIXES.find(([known]) => known.test(space));
            if (usual) prefixes.set(attribute.slice(6).toLowerCase(), usual[1]);
          }
        const colon = tag.indexOf(":");
        const prefix = tag.slice(0, Math.max(0, colon)).toLowerCase();
        const local = prefixes.has(prefix) ? (prefixes.get(prefix) as string) : prefix;
        const written = `${local && `${local}:`}${tag.slice(colon + 1)}`;
        const element = { name: written.toLowerCase(), written, attributes, content: [] };
        open[open.length - 1]?.content.push(element);
        open.push(element);
      },
      ontext(text) {
        if (stopped) return;
        const { content } = open[open.length - 1] as FeedElement;
        const last = content.length - 1;
        if (typeof content[last] === "string") content[last] += text;
        else content.push(text);
      },
      onclosetag() {
        if (!stopped && open.length > 1) open.pop();
      },
    },
    { xmlMode: true, decodeEntities: true },
  );
  for (let at = 0; at < markup.length && !stopped; at += PART)
    parser.write(markup.slice(at, at + PART));
  if (!stopped) parser.end();
  return top;
}

export function childElements(element: FeedElement): FeedElement[] {
  return element.content.filter((c): c is FeedElement => typeof c !== "string");
}

/** Every element of a name under one, in the order of the document. */
export function elementsNamed(element: FeedElement, name: string): FeedElement[] {
  const found: FeedElement[] = [];
  const ahead = childElements(element).reverse();
  for (let next = ahead.pop(); next; next = ahead.pop()) {
    if (next.name === name) found.push(next);
    for (let i = next.content.length - 1; i >= 0; i--) {
      const inside = next.content[i];
      if (typeof inside === "object") ahead.push(inside);
    }
  }
  return found;
}

/** What begins an entry: in a feed whose entries are not closed, each lies inside the one before. */
const ENTRY = new Set(["item", "entry"]);

/**
 * An element's text. It ends where the next entry begins, or every entry of a feed that closes
 * none would be read once for each one ahead of it.
 */
export function elementText(element: FeedElement): string {
  let text = "";
  const ahead = [...element.content].reverse();
  for (let next = ahead.pop(); next !== undefined; next = ahead.pop()) {
    if (typeof next === "string") text += next;
    else if (ENTRY.has(next.name)) break;
    else
      for (let i = next.content.length - 1; i >= 0; i--)
        ahead.push(next.content[i] as string | FeedElement);
  }
  return text;
}

const VOID = new Set("area base br col embed hr img input link meta source track wbr".split(" "));
const escapeText = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** What an element holds as HTML, up to `limit` characters: Atom's `xhtml` content is elements. */
export function innerHtml(element: FeedElement, limit: number): string {
  let html = "";
  const ahead: (string | FeedElement | { close: string })[] = [...element.content].reverse();
  for (let next = ahead.pop(); next !== undefined && html.length < limit; next = ahead.pop()) {
    if (typeof next === "string") html += escapeText(next);
    else if ("close" in next) html += `</${next.close}>`;
    else if (ENTRY.has(next.name)) break;
    else {
      const attributes = Object.entries(next.attributes)
        .map(([name, value]) => ` ${name}="${escapeText(value).replace(/"/g, "&quot;")}"`)
        .join("");
      html += `<${next.written}${attributes}>`;
      if (VOID.has(next.name) && !next.content.length) continue;
      ahead.push({ close: next.written });
      for (let i = next.content.length - 1; i >= 0; i--)
        ahead.push(next.content[i] as string | FeedElement);
    }
  }
  return html;
}
