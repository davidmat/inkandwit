/**
 * A book's table of contents (#1115). Many books name a chapter there alone, and its file begins
 * with the first sentence: the name is put where the contents lead to, as a heading.
 */
import { DOMParser } from "linkedom";

/** Where an entry of the contents leads to in its file, and what it calls that place. */
export interface ContentsEntry {
  title: string;
  /** The id of an element of the file; empty for the file's beginning. */
  place: string;
  /** How deep it stands, from 0. */
  deep: number;
}

const ENTRIES = 5_000;
const HEADINGS = "h1, h2, h3, h4, h5, h6";
const LAST_LEVEL = 4;

/**
 * The entries of the first list that has any, by the file each leads to: EPUB 3's page of
 * contents, then the older NCX.
 */
export function readContents(
  lists: { path: string; text: string; isNav: boolean }[],
  resolve: (base: string, href: string) => string,
): Map<string, ContentsEntry[]> {
  const found = new Map<string, ContentsEntry[]>();
  for (const { path, text, isNav } of lists) {
    const document = new DOMParser().parseFromString(text, "text/xml") as unknown as Document;
    if (!document.documentElement) continue;
    const entries = isNav ? navEntries(document) : ncxEntries(document);
    for (const { href, title, deep } of entries.slice(0, ENTRIES)) {
      const name = title.replace(/\s+/g, " ").trim();
      if (!name || !href) continue;
      const file = resolve(path, href);
      const entry = { title: name, place: decode(href.split("#")[1] ?? ""), deep };
      found.set(file, [...(found.get(file) ?? []), entry]);
    }
    if (found.size) break;
  }
  return found;
}

type Found = { href: string | null; title: string; deep: number };

function depth(el: Element, tag: RegExp): number {
  let deep = -1;
  for (let up: Element | null = el; up; up = up.parentElement) if (tag.test(up.tagName)) deep++;
  return Math.max(0, deep);
}

function navEntries(document: Document): Found[] {
  const lists = Array.from(document.querySelectorAll("nav"));
  const list = lists.find((nav) => /\btoc\b/.test(nav.getAttribute("epub:type") ?? "")) ?? lists[0];
  return Array.from(list?.querySelectorAll("a[href]") ?? []).map((link) => ({
    href: link.getAttribute("href"),
    title: link.textContent ?? "",
    deep: depth(link, /^ol$/i),
  }));
}

function ncxEntries(document: Document): Found[] {
  return Array.from(document.querySelectorAll("navPoint")).map((point) => {
    const own = (tag: RegExp) => Array.from(point.children).find((el) => tag.test(el.tagName));
    return {
      href: own(/content$/i)?.getAttribute("src") ?? null,
      title: own(/navLabel$/i)?.textContent ?? "",
      deep: depth(point, /navPoint$/i),
    };
  });
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const BLOCK = /^(?:p|div|h[1-6]|li|blockquote|section|figure|td|dt|dd|body)$/i;

/** Gives the places of a chapter that the contents name a heading, where they have none. */
export function headChapter(document: Document, entries: ContentsEntry[]): void {
  for (const { title, place, deep } of entries) {
    const target = place ? document.getElementById(place) : document.body;
    const text = target && firstText(target, document.body);
    if (!text) continue;
    let block = text.parentElement;
    while (block && !BLOCK.test(block.tagName)) block = block.parentElement;
    if (!block || text.parentElement?.closest(HEADINGS)) continue;
    const heading = document.createElement(`h${Math.min(LAST_LEVEL, 1 + deep)}`);
    heading.textContent = title;
    // A line that only looks like a heading says the same: it becomes one.
    const says = letters(block.textContent ?? "");
    if (!/^(?:body|section)$/i.test(block.tagName) && says === letters(title)) {
      for (const el of [block, ...Array.from(block.querySelectorAll("[id]"))])
        if (el.id && !heading.id) heading.id = el.id;
      block.replaceWith(heading);
    } else if (/^body$/i.test(block.tagName)) text.before(heading);
    else block.before(heading);
  }
}

/** The first words in an element, or after it. */
function firstText(from: Element, end: Element): ChildNode | null {
  let node: ChildNode | null = from;
  while (node) {
    if (node.nodeType === 3 && node.textContent?.trim()) return node;
    if (node.firstChild) {
      node = node.firstChild;
      continue;
    }
    while (node && !node.nextSibling) {
      node = node.parentElement;
      if (!node || node === end) return null;
    }
    node = node?.nextSibling ?? null;
  }
  return null;
}

/** Takes away what a chapter's own styles hide: such words are not the book's to read. */
export function removeHidden(document: Document): void {
  for (const el of Array.from(document.querySelectorAll("[style]")))
    if (
      /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(
        el.getAttribute("style") ?? "",
      )
    )
      el.remove();
}
