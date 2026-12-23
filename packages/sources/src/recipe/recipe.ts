/**
 * Recipes (decision 1012): how to read the entries of a page that has no feed. A recipe is data,
 * a CSS selector for each part of an entry, so running one needs no model and no sandbox, and an
 * admin can read and correct it.
 */
import type { FeedPageEntry, FeedRecipe } from "@library/schema";
import { SourceError } from "../connector";
import { namedFeeds, pageDocument, type XmlElement } from "../feed/parse";
import { oneLine, truncate } from "../text";
import { pageDate } from "./dates";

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

/** Reads a recipe from data of any origin; null when it is not one. Empty selectors count as null. */
export function readRecipe(value: unknown): Recipe | null {
  if (typeof value !== "object" || value === null) return null;
  const given = value as Record<string, unknown>;
  const recipe: Recipe = { entry: "", link: null, title: null, date: null, summary: null };
  for (const part of RECIPE_PARTS) {
    const selector = given[part];
    if (selector === null || selector === undefined) continue;
    if (typeof selector !== "string" || selector.length > MAX_SELECTOR) return null;
    if (selector.trim()) recipe[part] = selector.trim();
  }
  return recipe.entry ? recipe : null;
}

/** The entries a recipe finds on a page, in the page's order, each address once. */
export function runRecipe(html: string, address: string, recipe: Recipe): PageEntry[] {
  const document = pageDocument(html);
  const base = baseOf(document, address);
  const page = withoutFragment(new URL(address));
  const entries = new Map<string, PageEntry>();
  for (const element of select(document, recipe.entry, "entry")) {
    if (entries.size >= MAX_PAGE_ENTRIES) break;
    const link = recipe.link === null ? element : first(element, recipe.link, "link");
    const url = webAddress(link?.getAttribute("href"), base);
    if (!link || !url || url === page || entries.has(url)) continue;
    const named = recipe.title === null ? link : first(element, recipe.title, "title");
    const title = oneLine(named?.textContent);
    if (!title) continue;
    const summary =
      recipe.summary === null
        ? null
        : oneLine(first(element, recipe.summary, "summary")?.textContent);
    entries.set(url, {
      url,
      title: truncate(title, MAX_TITLE),
      published: recipe.date === null ? null : dateOf(first(element, recipe.date, "date")),
      summary: summary && summary !== title ? truncate(summary, MAX_SUMMARY) : null,
    });
  }
  return [...entries.values()];
}

/** The page's own name, for the feed's title. */
export function pageTitle(html: string): string | null {
  const document = pageDocument(html);
  for (const meta of document.querySelectorAll('meta[property="og:title"]')) {
    const title = oneLine(meta.getAttribute("content"));
    if (title) return truncate(title, MAX_TITLE);
  }
  for (const element of document.querySelectorAll("title")) {
    const title = oneLine(element.textContent);
    if (title) return truncate(title, MAX_TITLE);
  }
  return null;
}

type Scope = { querySelectorAll(selector: string): Iterable<XmlElement> };

/** A selector the engine cannot read is the recipe's fault, and is named in the error. */
function select(scope: Scope, selector: string, part: string): XmlElement[] {
  try {
    return [...scope.querySelectorAll(selector)];
  } catch {
    throw new SourceError(`the recipe's selector for the ${part} cannot be read`, false);
  }
}

function first(scope: Scope, selector: string, part: string): XmlElement | null {
  return select(scope, selector, part)[0] ?? null;
}

/** `<time datetime>` where the page has it, else the words it shows. */
function dateOf(element: XmlElement | null): number | null {
  if (!element) return null;
  const time = element.getAttribute("datetime") ? element : first(element, "[datetime]", "date");
  return pageDate(time?.getAttribute("datetime")) ?? pageDate(element.textContent);
}

function baseOf(document: Scope, address: string): string {
  const [base] = select(document, "base[href]", "page");
  return webAddress(base?.getAttribute("href"), address) ?? address;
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
  return namedFeeds(pageDocument(html), address);
}
