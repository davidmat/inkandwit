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
    // Portuguese
    "ver também",
    "referências",
    "notas e referências",
    "ligações externas",
    "leitura adicional",
    // Russian
    "см\\. также",
    "примечания",
    "литература",
    "ссылки",
    "источники",
    // Polish
    "zobacz też",
    "przypisy",
    "uwagi",
    "linki zewnętrzne",
    // Swedish
    "se även",
    "referenser",
    "noter",
    "fotnoter",
    "källor",
    "externa länkar",
    "vidare läsning",
    "litteratur",
  ].join("|")})$`,
  "i",
);

export const wikipedia: SiteExtractor = {
  name: "site-wikipedia",
  version: "2",
  matches: (url) =>
    /(^|\.)wikipedia\.org$/.test(url.hostname) &&
    (url.pathname.startsWith("/wiki/") ||
      // A permanent link, or one to an older version of the article.
      (url.pathname === "/w/index.php" && url.searchParams.has("title"))),
  extract(document, url) {
    const root = document.querySelector("#mw-content-text .mw-parser-output");
    if (!root) return null;
    keepRecordings(root, document);
    keepGalleries(root, document);
    keepInfobox(root, document);
    for (const selector of REMOVE)
      for (const el of Array.from(root.querySelectorAll(selector))) el.remove();
    // "(d)", the French edition's way to Wikidata behind a name without an article.
    for (const a of Array.from(root.querySelectorAll('small > a[href*="wikidata.org/wiki/Q"]')))
      if (a.textContent?.trim() === "d") a.parentElement?.remove();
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

/** The boxes of facts beside an article, by the names the editions give them. */
const INFOBOX = ".infobox, .infobox_v2, .infobox_v3";
/** The most rows of an infobox that are kept: it is an article's card, not its data. */
const MAX_FACTS = 12;
/** A picture narrower than this is a flag or a mark in a row. */
const LEAD_WIDTH = 100;

/**
 * An article's infobox holds its lead picture and its facts (decision 1636). The picture opens the
 * article, as it does on the page, and the plain facts are a table under the first paragraph.
 */
function keepInfobox(root: Element, document: Document): void {
  const box = root.querySelector(INFOBOX);
  if (!box) return;
  for (const el of Array.from(box.querySelectorAll("style, .reference, .noprint, .navbar")))
    el.remove();
  const first = Array.from(root.querySelectorAll("p")).find(
    (p) => p.textContent?.trim() && !p.closest(REMOVE.filter((s) => s !== "style").join(", ")),
  );
  // A name that comes again is of another part of the box, whose heading is not kept.
  const named = new Set<string>();
  const facts = Array.from(box.querySelectorAll("tr")).flatMap((row) => {
    const [name, value, ...more] = Array.from(row.children);
    const plain =
      name?.tagName === "TH" &&
      value?.tagName === "TD" &&
      !more.length &&
      !row.querySelector("table, img, ul, ol") &&
      name.textContent?.trim() &&
      value.textContent?.trim();
    const label = name?.textContent?.trim() ?? "";
    if (!plain || named.has(label)) return [];
    named.add(label);
    for (const cell of [name, value]) cell.removeAttribute("colspan");
    return [row];
  });
  const picture = Array.from(box.querySelectorAll("img")).find(
    (img) => Number(img.getAttribute("width")) >= LEAD_WIDTH,
  );
  if (facts.length > 1 && first) {
    const table = document.createElement("table");
    table.append(...facts.slice(0, MAX_FACTS));
    first.after(table);
  }
  if (picture) {
    const cell = picture.closest("td, .images, div");
    const caption =
      cell?.querySelector(".infobox-caption, .legend") ??
      (cell?.nextElementSibling?.matches(".legend") ? cell.nextElementSibling : null);
    root.prepend(figure(document, picture, caption));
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
