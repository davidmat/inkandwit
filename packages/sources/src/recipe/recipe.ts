/**
 * Recipes (decision 1012): how to read the entries of a page that has no feed. A recipe is data,
 * a CSS selector for each part of an entry, so running one needs no model and no sandbox, and an
 * admin can read and correct it.
 */
import type { FeedPageEntry, FeedRecipe } from "@library/schema";
import { SourceError } from "../connector";
import { pageLinks } from "../feed/links";
import { oneLine, truncate } from "../text";
import { pageDate } from "./dates";
import { type Page, type PageElement, readPageTree, textOf } from "./page";
import { compile, find } from "./select";

export type Recipe = FeedRecipe;

export const RECIPE_PARTS = ["entry", "link", "title", "date", "summary"] as const;

export type PageEntry = FeedPageEntry;

/** A selector longer than this is no selector a person would write or check. */
export const MAX_SELECTOR = 300;
/** Entries read from one page at most: the newest are at the top of nearly every listing. */
export const MAX_PAGE_ENTRIES = 50;
/** With fewer than this, a page is no list, or the recipe is wrong. */
export const MIN_PAGE_ENTRIES = 2;
const MAX_TITLE = 300;
const MAX_SUMMARY = 500;
/** Elements a recipe takes for entries that are looked at, to find the first `MAX_PAGE_ENTRIES`. */
const MAX_TRIED = 5_000;

/** Reads a recipe from data of any origin; null when it is not one. Empty selectors count as null. */
export function readRecipe(value: unknown): Recipe | null {
  if (typeof value !== "object" || value === null) return null;
  const given = value as Record<string, unknown>;
  const recipe: Recipe = { entry: "", link: null, title: null, date: null, summary: null };
  for (const part of RECIPE_PARTS) {
    const selector = given[part];
    if (selector === null || selector === undefined) continue;
    if (typeof selector !== "string" || selector.length > MAX_SELECTOR) return null;
    if (!selector.trim()) continue;
    try {
      // A part may begin with a step to the entry's sibling; an entry has nothing to begin at.
      if (part === "entry" && /^[+~>]/.test(selector.trim())) return null;
      compile(selector.trim());
    } catch {
      return null;
    }
    recipe[part] = selector.trim();
  }
  return recipe.entry ? recipe : null;
}

/** The entries a recipe finds on a page, in the page's order, each address once. */
export function runRecipe(html: string, address: string, recipe: Recipe): PageEntry[] {
  const page = readPageTree(html);
  const base = baseOf(page, address);
  const self = withoutFragment(new URL(address));
  const tried = select(page, recipe.entry, "entry").slice(0, MAX_TRIED);
  const part = (name: "link" | "title" | "date" | "summary") => {
    const selector = recipe[name];
    if (selector === null) return null;
    const found = select(page, selector, name, tried);
    const beside = /^\s*[+~]/.exec(selector)?.[0].trim();
    return beside ? after(found, page, beside === "+", tried) : within(found, true);
  };
  const [links, titles, dates, summaries] = [
    part("link"),
    part("title"),
    part("date"),
    part("summary"),
  ];
  const times = within(select(page, "[datetime]", "date"));
  const entries = new Map<string, PageEntry>();
  for (const element of tried) {
    if (entries.size >= MAX_PAGE_ENTRIES) break;
    const link = links ? links(element) : element;
    const url = webAddress(link?.attributes.href, base);
    if (!link || !url || url === self || entries.has(url)) continue;
    const title = named(titles ? titles(element) : link);
    if (!title) continue;
    const summary = words(summaries?.(element));
    entries.set(url, {
      url,
      title: truncate(title, MAX_TITLE),
      published: dateOf(dates?.(element) ?? null, times),
      summary: summary && summary !== title ? truncate(summary, MAX_SUMMARY) : null,
    });
  }
  return [...entries.values()];
}

/** Every web address the page links to, as `runRecipe` writes an entry's. */
export function pageAddresses(html: string, address: string): string[] {
  const page = readPageTree(html);
  const base = baseOf(page, address);
  const links = select(page, "a[href]", "page").map((a) => webAddress(a.attributes.href, base));
  return [...new Set(links.filter((url): url is string => url !== null))];
}

/** The page's own name, for the feed's title. */
export function pageTitle(html: string): string | null {
  const page = readPageTree(html);
  for (const meta of select(page, 'meta[property="og:title"]', "page")) {
    const title = oneLine(meta.attributes.content);
    if (title) return truncate(title, MAX_TITLE);
  }
  for (const element of select(page, "title", "page")) {
    const title = words(element);
    if (title) return truncate(title, MAX_TITLE);
  }
  return null;
}

/** A selector the engine cannot read is the recipe's fault, and is named in the error. */
function select(page: Page, selector: string, part: string, scope?: PageElement[]): PageElement[] {
  try {
    return find(page, compile(selector), scope);
  } catch {
    throw new SourceError(`the recipe's selector for the ${part} cannot be read`, false);
  }
}

/** The first of these elements, which are in the page's order, from one place to another. */
function firstIn(found: PageElement[], from: number, to: number): PageElement | null {
  let low = 0;
  let high = found.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((found[middle] as PageElement).at >= from) high = middle;
    else low = middle + 1;
  }
  const next = found[low];
  return next && next.at < to ? next : null;
}

/**
 * Answers the first of these elements inside another, or the other itself when it is one of them
 * and may be: a list's term that is its date, a release that carries its own.
 */
function within(
  found: PageElement[],
  orItself = false,
): (around: PageElement) => PageElement | null {
  return (around) =>
    firstIn(found, around.at + 1, around.end) ??
    (orItself ? firstIn(found, around.at, around.at + 1) : null);
}

/**
 * Answers the first of these elements beside an entry, for one that is made of several elements:
 * a list's term and its description, or the rows of a table. In the next one alone, or in all up
 * to the next entry.
 */
function after(
  found: PageElement[],
  page: Page,
  nextAlone: boolean,
  entries: PageElement[],
): (entry: PageElement) => PageElement | null {
  return (entry) => {
    const next = page.elements[entry.end];
    if (next?.previous !== entry) return null;
    const last = entry.parent?.end ?? page.elements.length;
    const to = nextAlone ? next.end : (firstIn(entries, entry.end, last)?.at ?? last);
    return firstIn(found, entry.end, to);
  };
}

const words = (element: PageElement | null | undefined) =>
  element ? oneLine(textOf(element)) : null;

/** What an element is called: its words, or what it says in their place, as a picture does. */
function named(element: PageElement | null | undefined): string | null {
  const shown = words(element);
  if (shown || !element) return shown;
  for (const inside of [element, ...some(element)])
    for (const name of ["alt", "aria-label", "title"]) {
      const said = oneLine(inside.attributes[name]);
      if (said) return said;
    }
  return null;
}

/** The first elements inside another. */
function some(element: PageElement, most = 30): PageElement[] {
  const found: PageElement[] = [];
  const ahead = [element];
  for (let next = ahead.pop(); next && found.length < most; next = ahead.pop()) {
    if (next !== element) found.push(next);
    const inside = next.content.slice(0, most).filter((c) => typeof c !== "string");
    ahead.push(...inside.reverse());
  }
  return found;
}

/** Dates an element carries in its attributes: what a pointer shows over "3 days ago", and such. */
function carried(element: PageElement): string[] {
  return [element, ...some(element)].flatMap(({ attributes }) =>
    Object.keys(attributes)
      .filter((name) => name === "title" || name === "content" || name.startsWith("data-"))
      .map((name) => attributes[name] as string),
  );
}

/** `<time datetime>` where the page has it, else the words it shows, else what it carries. */
function dateOf(
  element: PageElement | null,
  times: (around: PageElement) => PageElement | null,
): number | null {
  if (!element) return null;
  const time = element.attributes.datetime ? element : times(element);
  const exact = pageDate(time?.attributes.datetime) ?? pageDate(textOf(element));
  if (exact !== null) return exact;
  for (const value of carried(element)) {
    const date = pageDate(value) ?? moment(value);
    if (date !== null) return date;
  }
  return null;
}

/** A moment as a program writes it, in seconds or milliseconds: nothing else has as many digits. */
function moment(value: string): number | null {
  const at = /^\d{10}$/.test(value)
    ? Number(value) * 1000
    : /^\d{13}$/.test(value)
      ? Number(value)
      : null;
  return at !== null && at > Date.UTC(1990, 0) && at < Date.UTC(2200, 0) ? at : null;
}

function baseOf(page: Page, address: string): string {
  const base = page.elements.find((e) => e.tag === "base" && e.attributes.href !== undefined);
  return webAddress(base?.attributes.href, address) ?? address;
}

function webAddress(value: string | null | undefined, base: string): string | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(value.trim(), base);
    return url.protocol === "https:" || url.protocol === "http:" ? withoutFragment(url) : null;
  } catch {
    return null;
  }
}

function withoutFragment(url: URL): string {
  const copy = new URL(url);
  copy.hash = "";
  return copy.href;
}

/** The feeds a page names itself: a site that has its own needs none made. */
export function pageFeeds(html: string, address: string): string[] {
  return pageLinks(html, address).feeds;
}
