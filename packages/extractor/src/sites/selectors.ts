import { htmlToBlocks } from "../blocks";
import { normaliseCodeBlocks } from "../dom";
import type { SiteExtractor } from "./types";

interface SelectorSite {
  name: string;
  hosts: RegExp;
  /** Element holding the article. */
  content: string;
  /** Element holding the title, if it sits outside the content. */
  title?: string;
  remove?: string[];
  /** Further clean-up of the content element, after `remove`; the document is the whole page. */
  clean?: (root: Element, document: Document) => void;
}

/** A site extractor described by selectors: where the article is and what to drop from it. */
export function selectorSite(site: SelectorSite): SiteExtractor {
  return {
    name: `site-${site.name}`,
    version: "1",
    matches: (url) => site.hosts.test(url.hostname),
    extract(document, url) {
      const root = document.querySelector(site.content);
      if (!root) return null;
      const title = site.title
        ? document.querySelector(site.title)?.textContent?.replace(/\s+/g, " ").trim()
        : undefined;
      for (const selector of site.remove ?? [])
        for (const el of Array.from(root.querySelectorAll(selector))) el.remove();
      site.clean?.(root, document);
      normaliseCodeBlocks(document);
      const blocks = htmlToBlocks(root, { baseUrl: url.toString() });
      if (title) blocks.unshift({ type: "heading", level: 1, content: [{ text: title }] });
      return title ? { blocks, title } : { blocks };
    },
  };
}

export const selectorSites: SiteExtractor[] = [
  selectorSite({
    // Repository pages: the README is the article. Generic extractors take its license and
    // author sections for page furniture.
    name: "github",
    hosts: /^github\.com$/,
    content: "article.markdown-body",
    remove: ["a.anchor"],
    clean: withoutHeaderLinkRows,
  }),
  selectorSite({
    // The page's main element also holds the sponsor list, a Patreon box and another article.
    name: "fasterthanlime",
    hosts: /^fasterthanli\.me$/,
    content: ".page-markup",
    title: "h1",
    remove: [
      "h1",
      ".byline",
      ".language-tag",
      ".page-metadata",
      ".old-page-note",
      "details.inline-toc",
    ],
    clean: (root) => {
      // A short bar marks the end of the article; sponsors and a Patreon box follow it.
      const end = root.querySelector(".article-end");
      while (end?.nextElementSibling) end.nextElementSibling.remove();
      end?.remove();
    },
  }),
  selectorSite({
    // LWN articles: Defuddle keeps the reader comments that follow the article.
    name: "lwn",
    hosts: /^lwn\.net$/,
    content: ".ArticleText",
    title: ".PageHeadline h1",
    remove: ["blockquote.ad", ".FeatureByline", "table.IndexEntries", "details.CommentBox"],
  }),
  selectorSite({
    // SQLite's documentation: the page sits in `.fancy`, its title in a <div>.
    name: "sqlite",
    hosts: /^(www\.)?sqlite\.org$/,
    content: ".fancy",
    title: ".fancy_title",
    remove: [".fancy_title", "details.fancy_toc", '[style*="display:none"]'],
    clean: (root) => {
      // Labels of syntax diagrams that are folded away, each with a "show" button.
      for (const button of Array.from(root.querySelectorAll('button[onclick^="hideorshow"]')))
        if (button.textContent?.trim() === "show") button.closest("p")?.remove();
      for (const p of Array.from(root.querySelectorAll("p")))
        if (/^This page was last updated/.test(p.textContent?.trim() ?? "")) p.remove();
    },
  }),
  selectorSite({
    name: "postgresql",
    hosts: /^www\.postgresql\.org$/,
    content: "#docContent .sect1, #docContent .chapter, #docContent .sect2",
    remove: ["a.id_link"],
  }),
  selectorSite({
    name: "nos",
    hosts: /^nos\.nl$/,
    content: "[class$='_storyTell']",
    title: "main h1",
  }),
  selectorSite({
    name: "stilldrinking",
    hosts: /(?:^|\.)stilldrinking\.org$/,
    content: ".essay .entry",
    title: ".essay h1",
    clean: (root, document) => {
      // The "Future »" and "« Past" links the page's script adds under the essay.
      for (const div of Array.from(root.querySelectorAll("div")))
        if (/^future\s*»\s*«\s*past$/i.test((div.textContent ?? "").trim())) div.remove();
      // The essay's closing illustration sits outside it, captioned with the author's line.
      const pip = document.querySelector("p.pip");
      if (pip?.textContent?.trim()) root.append(pip.cloneNode(true));
    },
  }),
  selectorSite({
    // Generic extractors drop the book's sidebar boxes ("Logarithmic Scalability") and keep the
    // author, book and newsletter boxes below the article.
    name: "use-the-index-luke",
    hosts: /(^|\.)use-the-index-luke\.com$/,
    content: "#article",
    title: "h1#main-title",
    remove: [".booksidebar-close"],
    clean: (root) => {
      // A box promoting the author's lists, stickers, book and training.
      for (const box of Array.from(root.querySelectorAll(".admonition-wrapper")))
        if (/^if you like this page/i.test(box.querySelector("h4")?.textContent?.trim() ?? ""))
          box.remove();
    },
  }),
];

/**
 * README headers often carry a row of links (Docs • Discord • X) or a lone link styled as a
 * heading ("Read the docs →") before the first section: navigation, not text. Drops rows
 * made only of links that come before the first second-level heading.
 */
function withoutHeaderLinkRows(root: Element): void {
  for (const el of Array.from(root.querySelectorAll("*"))) {
    if (el.matches("h2")) break;
    if (!el.matches("p, h3, h4, h5, h6, div[align]") || el.querySelector("h1, h2")) continue;
    const links = Array.from(el.querySelectorAll("a"));
    if (links.length === 0 || el.querySelector("img, pre, code")) continue;
    let rest = el.textContent ?? "";
    for (const link of links) rest = rest.replace(link.textContent ?? "", "");
    if (/^[\s•·|/,-]*$/u.test(rest)) el.remove();
  }
}
