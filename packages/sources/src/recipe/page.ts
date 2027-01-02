/**
 * A web page as the elements a recipe looks through, in the order of the document. Each knows where
 * it begins and ends in that order and which it is among its siblings, so a selector is answered by
 * going over the list and never by climbing or searching from one element to others (#1166).
 */
import { Parser } from "htmlparser2";
import { MAX_DEPTH, PART } from "../feed/xml";

/** Elements read of one page: no listing a person would read has more. */
export const MAX_ELEMENTS = 200_000;

export interface PageElement {
  tag: string;
  attributes: Record<string, string>;
  /** Its place in the document's order, and that of the first element after it and all it holds. */
  at: number;
  end: number;
  parent: PageElement | null;
  previous: PageElement | null;
  /** Which it is among its siblings, from 1, and among those of its own kind. */
  nth: number;
  nthOfType: number;
  content: (string | PageElement)[];
  children: number;
  /** Children by tag. */
  kinds: Map<string, number>;
}

export interface Page {
  /** Holds what the page writes; no element of it, and in no list. */
  root: PageElement;
  elements: PageElement[];
}

const element = (tag: string, attributes: Record<string, string>, at: number): PageElement => ({
  tag,
  attributes,
  at,
  end: at + 1,
  parent: null,
  previous: null,
  nth: 1,
  nthOfType: 1,
  content: [],
  children: 0,
  kinds: new Map(),
});

/** Reads a page up to its limits; what comes after them is left out. */
export function readPageTree(markup: string): Page {
  const root = element("", {}, -1);
  const elements: PageElement[] = [];
  const open = [root];
  const last: (PageElement | null)[] = [null];
  let stopped = false;
  const parser = new Parser({
    onopentag(name, attributes) {
      if (stopped) return;
      if (open.length > MAX_DEPTH || elements.length >= MAX_ELEMENTS) {
        stopped = true;
        return;
      }
      const tag = name.toLowerCase();
      const parent = open[open.length - 1] as PageElement;
      const made = element(tag, attributes, elements.length);
      made.parent = parent === root ? null : parent;
      made.previous = last[last.length - 1] ?? null;
      made.nth = ++parent.children;
      made.nthOfType = (parent.kinds.get(tag) ?? 0) + 1;
      parent.kinds.set(tag, made.nthOfType);
      parent.content.push(made);
      last[last.length - 1] = made;
      elements.push(made);
      open.push(made);
      last.push(null);
    },
    ontext(text) {
      if (stopped) return;
      const { content } = open[open.length - 1] as PageElement;
      const end = content.length - 1;
      if (typeof content[end] === "string") content[end] += text;
      else content.push(text);
    },
    onclosetag() {
      if (stopped || open.length < 2) return;
      (open.pop() as PageElement).end = elements.length;
      last.pop();
    },
  });
  for (let at = 0; at < markup.length && !stopped; at += PART)
    parser.write(markup.slice(at, at + PART));
  if (!stopped) parser.end();
  for (const left of open) left.end = elements.length;
  return { root, elements };
}

/** What a part of an entry may hold at most: a title or a date is far shorter. */
const MAX_TEXT = 20_000;
const MAX_NODES = 2_000;

/** An element's words, up to a limit. */
export function textOf(from: PageElement): string {
  let text = "";
  let nodes = 0;
  const ahead = [[...from.content.slice(0, MAX_NODES)].reverse()];
  while (ahead.length && text.length < MAX_TEXT && nodes < MAX_NODES) {
    const next = (ahead[ahead.length - 1] as (string | PageElement)[]).pop();
    if (next === undefined) {
      ahead.pop();
      continue;
    }
    nodes++;
    if (typeof next === "string") text += next;
    else if (next.tag !== "script" && next.tag !== "style")
      ahead.push(next.content.slice(0, MAX_NODES).reverse());
  }
  return text;
}
