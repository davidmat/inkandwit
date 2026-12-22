import type { Block } from "@library/schema";
import { htmlToBlocks } from "../blocks";
import type { SiteExtractor } from "./types";

/** Boxes, navigation and apparatus around a MediaWiki article, in any language edition. */
const REMOVE = [
  ".infobox",
  ".infobox_v2",
  ".infobox_v3",
  ".navbox",
  ".navbox-styles",
  ".vertical-navbox",
  ".sidebar",
  ".reflist",
  ".references",
  ".mw-references-wrap",
  "sup.reference",
  ".reference",
  ".mw-editsection",
  ".hatnote",
  ".toc",
  "#toc",
  ".metadata",
  ".ambox",
  ".noprint",
  ".shortdescription",
  ".mw-empty-elt",
  ".portal",
  ".portail",
  ".bandeau-portail",
  ".bandeau-container",
  ".bandeau-section",
  ".homonymie",
  ".sisterproject",
  ".side-box",
  ".navigation-only",
  ".wikidata-linkback",
  ".mwe-math-fallback-image-inline",
  ".mwe-math-fallback-image-display",
  ".printfooter",
  ".catlinks",
  ".Z3988",
  "style",
];

/** End-matter sections, by heading, in the languages the corpus holds. */
const END_MATTER = new RegExp(
  `^(?:${[
    // English
    "references",
    "references and notes",
    "notes and references",
    "see also",
    "external links",
    "external links and suggested reading",
    "further reading",
    "notes",
    "sources",
    "bibliography",
    "citations",
    "footnotes",
    // French
    "voir aussi",
    "notes et références",
    "références",
    "liens externes",
    "bibliographie",
    "articles connexes",
    "annexes",
    // Dutch
    "zie ook",
    "externe links?",
    "referenties",
    "bronnen",
    "literatuur",
    // German
    "literatur",
    "weblinks",
    "einzelnachweise",
    "siehe auch",
    "anmerkungen",
    // Spanish
    "véase también",
    "referencias",
    "enlaces externos",
    "bibliografía",
    "notas",
    // Italian
    "note",
    "bibliografia",
    "voci correlate",
    "altri progetti",
    "collegamenti esterni",
    // Japanese
    "脚注",
    "注釈",
    "出典",
    "参考文献",
    "書籍",
    "関連項目",
    "外部リンク",
  ].join("|")})$`,
  "i",
);

export const wikipedia: SiteExtractor = {
  name: "site-wikipedia",
  version: "1",
  matches: (url) => /(^|\.)wikipedia\.org$/.test(url.hostname) && url.pathname.startsWith("/wiki/"),
  extract(document, url) {
    const root = document.querySelector("#mw-content-text .mw-parser-output");
    if (!root) return null;
    keepRecordings(root, document);
    keepGalleries(root, document);
    for (const selector of REMOVE)
      for (const el of Array.from(root.querySelectorAll(selector))) el.remove();
    // Definition boxes are one-cell tables holding paragraphs: keep the paragraphs.
    for (const table of Array.from(root.querySelectorAll("table"))) {
      const cells = table.querySelectorAll("td, th");
      if (cells.length === 1 && cells[0]?.querySelector("p")) {
        const holder = document.createElement("div");
        for (const child of Array.from(cells[0].childNodes)) holder.appendChild(child);
        table.replaceWith(holder);
      }
    }
    for (const heading of Array.from(root.querySelectorAll("h2"))) {
      if (!END_MATTER.test((heading.textContent ?? "").trim())) continue;
      const start = heading.closest(".mw-heading") ?? heading;
      let node = start.nextElementSibling;
      start.remove();
      while (node) {
        const isSection = node.matches("h2, .mw-heading2");
        if (isSection && !END_MATTER.test((node.textContent ?? "").trim())) break;
        const next = node.nextElementSibling;
        node.remove();
        node = next;
      }
    }
    const title = document.querySelector("#firstHeading")?.textContent?.trim();
    const blocks = withoutEmptySections(htmlToBlocks(root, { baseUrl: url.toString() }));
    return title
      ? { blocks: [{ type: "heading", level: 1, content: [{ text: title }] }, ...blocks], title }
      : { blocks };
  },
};

function figure(document: Document, media: Element, caption: Element | null | undefined): Element {
  const el = document.createElement("figure");
  el.append(media);
  if (caption?.textContent?.trim()) {
    const words = document.createElement("figcaption");
    words.append(...Array.from(caption.childNodes));
    el.append(words);
  }
  return el;
}

/**
 * A "Listen" box holds a recording and its name. It goes with the other side boxes, so each
 * recording becomes a figure of its own; a box set in a picture's caption is put after it.
 */
function keepRecordings(root: Element, document: Document): void {
  for (const box of Array.from(root.querySelectorAll(".listen"))) {
    const place = box.closest("figure") ?? box;
    const figures = Array.from(box.querySelectorAll("audio")).map((audio) =>
      figure(document, audio, audio.closest(".haudio")?.querySelector(".listen-file-header")),
    );
    place.after(...figures);
    box.remove();
  }
}

/** A gallery is a list of boxes, each a picture and its caption: a figure each. */
function keepGalleries(root: Element, document: Document): void {
  for (const gallery of Array.from(root.querySelectorAll("ul.gallery"))) {
    const figures = Array.from(gallery.querySelectorAll(".gallerybox")).flatMap((box) => {
      const media = box.querySelector("img, video, audio");
      return media ? [figure(document, media, box.querySelector(".gallerytext"))] : [];
    });
    gallery.replaceWith(...figures);
  }
}

/** A section left with nothing but its heading (its only content was a hatnote) is dropped. */
function withoutEmptySections(blocks: Block[]): Block[] {
  return blocks.filter((block, i) => {
    if (block.type !== "heading") return true;
    const next = blocks[i + 1];
    return next !== undefined && !(next.type === "heading" && next.level <= block.level);
  });
}
