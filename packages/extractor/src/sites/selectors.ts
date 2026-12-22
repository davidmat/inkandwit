import { htmlToBlocks } from "../blocks";
import { normaliseCodeBlocks } from "../dom";
import { normaliseEmbeds } from "../embeds";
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
      normaliseEmbeds(document);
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
  selectorSite({
    // Acquired: the transcript and the sources are in dialogs behind two buttons, in the page's
    // source before the episode itself; they follow the notes. Everything else is menus, forms
    // and cards for other episodes.
    name: "acquired",
    hosts: /^www\.acquired\.fm$/,
    content: "main .episode-page-right",
    title: "main h1",
    clean: (root, document) => {
      const parts: (Element | null)[] = [];
      for (const notes of Array.from(root.querySelectorAll(".episode-rich-text"))) {
        const heading = notes.parentElement?.querySelector("h2");
        if (heading && !notes.contains(heading)) parts.push(heading);
        lowerHeadings(notes);
        parts.push(notes);
      }
      const dialog = (name: string, text: Element | null) => {
        if (!text?.textContent?.trim()) return;
        parts.push(textElement(document, "h2", name), text);
      };
      dialog("Transcript", document.querySelector("#transcript .episode-rich-text"));
      dialog("Sources", document.querySelector(".sources-rich-text"));
      keepOnly(root, parts);
    },
  }),
  selectorSite({
    // Changelog's podcasts: a speaker's name stands in a box beside the words, which generic
    // extractors drop with its picture, and so do the headings of the notes.
    name: "changelog",
    hosts: /^changelog\.com$/,
    content: "article.episode",
    title: "h1.episode-header-title",
    remove: [
      ".section_heading-note",
      ".visually_hidden",
      "thead[hidden]",
      'a[href*="github.com/thechangelog/transcripts"]',
    ],
    clean: (root, document) => {
      for (const turn of Array.from(root.querySelectorAll(".transcript-item"))) {
        const name = turn.querySelector(".transcript-item-speaker-name")?.textContent?.trim();
        const speaker = turn.querySelector(".transcript-item-speaker");
        // The site's own lines at both ends: "Play the audio", "Improvements are welcome".
        if (name === "Changelog") turn.remove();
        else if (name && speaker) {
          const line = document.createElement("p");
          line.append(textElement(document, "strong", name));
          speaker.replaceWith(line);
        }
      }
      keepOnly(root, [
        root.querySelector(".episode-header-subtitle"),
        root.querySelector(".episode-body-summary-description"),
        ...Array.from(root.querySelectorAll(".episode-body-section")).filter(
          (section) => !section.querySelector("#sponsors"),
        ),
      ]);
    },
  }),
  selectorSite({
    // Accidental Tech Podcast: the page's <h1> is the site's name.
    name: "atp",
    hosts: /^atp\.fm$/,
    content: "article",
    title: "article > header h2",
    remove: ["header", ".prevnext"],
    clean: (root) => {
      for (const p of Array.from(root.querySelectorAll("p"))) {
        const text = p.textContent?.trim() ?? "";
        if (/^sponsored by:?$/i.test(text)) {
          if (p.nextElementSibling?.tagName === "UL") p.nextElementSibling.remove();
          p.remove();
        } else if (/^become a member\b/i.test(text)) p.remove();
      }
    },
  }),
  selectorSite({
    // King Arthur's recipes: the times and the ingredients sit in sidebars, which generic
    // extractors drop, and a box selling a class sits inside a step.
    name: "king-arthur",
    hosts: /^www\.kingarthurbaking\.com$/,
    content: "main:has(.recipe__instructions)",
    title: ".quickview__title",
    remove: ['[id^="lesson-wrap"]'],
    clean: (root, document) => {
      const facts = Array.from(root.querySelectorAll(".quickview__sidebar .stat__item")).flatMap(
        (item) => {
          const label = item.querySelector(".label");
          const name = label?.textContent?.trim();
          label?.remove();
          const value = item.textContent?.replace(/\s+/g, " ").trim();
          return name && value ? [textElement(document, "p", `${name}: ${value}`)] : [];
        },
      );
      const steps = Array.from(root.querySelectorAll(".recipe-steps__list"));
      const ingredients = root.querySelector(".ingredients-list");
      keepOnly(root, [
        root.querySelector(".quickview__description"),
        ...facts,
        ingredients && textElement(document, "h2", "Ingredients"),
        ingredients,
        textElement(document, "h2", "Instructions"),
        ...steps,
        root.querySelector(".recipe__tips"),
      ]);
    },
  }),
  selectorSite({
    // Josh W. Comeau's interactive articles: live demos stand between the paragraphs, and code
    // runs in a playground. The class names are the build's, so the rules read the structure.
    name: "josh-comeau",
    hosts: /^www\.joshwcomeau\.com$/,
    content: "article",
    title: "h1",
    clean: interactiveArticle,
  }),
  selectorSite({
    // Red Blob Games: the choices beside a diagram ("Pick a grid type") are not text, but the
    // same choices inside a sentence or a list are.
    name: "red-blob-games",
    hosts: /^www\.redblobgames\.com$/,
    content: "main",
    title: "h1",
    remove: [
      "h1",
      "address",
      "#table-of-contents",
      "a.anchor",
      ".print-endnote",
      ".show-for-touch",
      "script",
      "figure button",
    ],
    clean: (root) => {
      for (const label of Array.from(root.querySelectorAll("p label, li label")))
        label.replaceWith(...Array.from(label.childNodes));
      // What is left of a line of choices once the choices are gone.
      for (const label of Array.from(root.querySelectorAll("label"))) {
        const line = label.closest("div");
        if (line && !line.querySelector("p, pre, figure, ul, ol")) line.remove();
        else label.remove();
      }
      for (const el of Array.from(root.querySelectorAll("figure > strong, figcaption")))
        if (/:$/.test(el.textContent?.trim() ?? "")) el.remove();
    },
  }),
];

/**
 * Leaves the author's text of an interactive article: a box of words with controls of its own
 * and no paragraph, code or frame is a live demo.
 */
function interactiveArticle(root: Element, document: Document): void {
  // A word that opens a tooltip is part of its sentence; the tooltip and its mark are not.
  for (const el of Array.from(root.querySelectorAll('[role="tooltip"]'))) el.remove();
  for (const button of Array.from(root.querySelectorAll("button[popovertarget]"))) {
    const words = (button.textContent ?? "").trim().replace(/[?*]$/, "");
    button.replaceWith(document.createTextNode(words));
  }
  for (const link of Array.from(root.querySelectorAll('h2 > a[href^="#"], h3 > a[href^="#"]')))
    link.remove();
  for (const span of Array.from(root.querySelectorAll("a span")))
    if (!span.children.length && span.textContent?.trim() === "(opens in new tab)") span.remove();
  for (const title of Array.from(root.querySelectorAll("aside > strong"))) {
    const line = document.createElement("p");
    title.replaceWith(line);
    line.append(title);
  }
  // The page's own boxes: the contents, a note only a phone shows, one only an old browser shows
  // and the date with the visitors' count.
  for (const child of Array.from(root.children)) {
    if (child.tagName !== "DIV" && !child.matches("a[id]")) continue;
    if (
      child.matches("a[id]") ||
      child.querySelector("nav") ||
      child.firstElementChild?.tagName === "ASIDE" ||
      /^last updated on/i.test(child.textContent?.trim() ?? "")
    )
      child.remove();
  }
  // A playground's editor holds the code; the coloured copy under it has lost its lines.
  for (const editor of Array.from(root.querySelectorAll("textarea"))) {
    let box: Element = editor;
    while (box.parentElement && !box.parentElement.matches("article, aside, aside > div"))
      box = box.parentElement;
    const name = box.querySelector("header p")?.textContent?.trim();
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    // Its markup, not its text: linkedom leaves a textarea's entities as they are written.
    code.innerHTML = editor.innerHTML;
    code.setAttribute("class", "language-html");
    pre.append(code);
    if (name && name !== "Code Playground") box.before(textElement(document, "p", name));
    box.replaceWith(pre);
  }
  for (const box of Array.from(root.querySelectorAll("div"))) {
    if (!box.isConnected || box.querySelector("p, pre, iframe, video, h2, h3")) continue;
    if (box.querySelector("button, input, select, label")) box.remove();
  }
  for (const button of Array.from(root.querySelectorAll("button"))) button.remove();
}

function textElement(document: Document, tag: string, text: string): Element {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}

/** Leaves these elements in the root, in this order, and nothing else. */
function keepOnly(root: Element, parts: (Element | null)[]): void {
  for (const part of parts) part?.remove();
  for (const child of Array.from(root.childNodes)) child.remove();
  for (const part of parts) if (part) root.append(part);
}

/** Sets a part's headings one level down, under the heading the page gives the part. */
function lowerHeadings(part: Element): void {
  for (const heading of Array.from(part.querySelectorAll("h2, h3"))) {
    const lower = part.ownerDocument.createElement(heading.tagName === "H2" ? "h3" : "h4");
    lower.append(...Array.from(heading.childNodes));
    heading.replaceWith(lower);
  }
}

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
