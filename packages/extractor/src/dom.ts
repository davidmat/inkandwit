import { platformVideo, platformVideoPage } from "@library/schema/urls";
import { parseHTML } from "linkedom";
import {
  carryPlaces,
  codeLanguage,
  codeText,
  isHiddenByStyle,
  LATE,
  LATE_SETS,
  mathLatex,
  pictureAddress,
  placeOf,
  writeTicks,
} from "./blocks";
import { EMBEDDED, embeddedBlock, standInForEmbedded } from "./embedded";
import { codeOfFile, normaliseEmbeds } from "./embeds";

/** Parses an HTML document with linkedom, which runs in Workers, Node and the browser. */
export function parseDocument(html: string): Document {
  const { document } = parseHTML(html);
  flattenShadowRoots(document);
  limitDepth(document);
  return document as unknown as Document;
}

/** How deep a page's elements are read: the deepest page of the corpus has 43 levels. */
const MAX_DEPTH = 80;

/** Boxes that say nothing of what they hold. */
const PLAIN_BOX = new Set(["DIV", "SPAN", "SECTION", "ARTICLE", "FONT", "CENTER"]);

/**
 * Keeps a page's elements from standing too deep in one another: everything after this walks the
 * tree by calling itself, and asks at each level for what is below it. A box that holds only
 * another box goes, and past `MAX_DEPTH` an element gives way to what it holds. Each element is
 * moved once.
 */
export function limitDepth(document: Document): void {
  const root = document.documentElement;
  if (!root || !isDeeper(root, MAX_DEPTH)) return;
  for (const box of Array.from(
    root.querySelectorAll("div, span, section, article, font, center"),
  )) {
    const only = onlyChild(box);
    // One with a name of its own is looked for by it.
    if (only && PLAIN_BOX.has(only.tagName) && !box.id) box.replaceWith(only);
  }
  const waiting: [Element, number][] = [[root, 0]];
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    const [el, depth] = next;
    const inside = Array.from(el.children);
    if (depth <= MAX_DEPTH || !inside.length || !el.parentElement) {
      for (const child of inside) waiting.push([child, depth + 1]);
      continue;
    }
    // A drawing without its structure is another drawing.
    if (el.tagName.toLowerCase() === "svg") {
      el.remove();
      continue;
    }
    el.replaceWith(...Array.from(el.childNodes));
    for (const child of inside) waiting.push([child, depth]);
  }
}

function isDeeper(root: Element, most: number): boolean {
  let level = [root];
  for (let depth = 0; level.length; depth++) {
    if (depth > most) return true;
    level = level.flatMap((el) => Array.from(el.children));
  }
  return false;
}

/** The one element in a box without words of its own, if that is all it holds. */
function onlyChild(box: Element): Element | null {
  let only: Element | null = null;
  for (let node = box.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 3 && node.textContent?.trim()) return null;
    if (node.nodeType !== 1) continue;
    if (only) return null;
    only = node as Element;
  }
  return only;
}

/**
 * Captured pages keep open shadow roots as declarative `<template shadowrootmode>` (MDN puts its
 * code examples there). Extractors only see the light DOM, so the shadow content is put in place
 * of the host's children, with slots filled by the host's light children.
 */
export function flattenShadowRoots(document: Document): void {
  for (;;) {
    const template = document.querySelector("template[shadowrootmode], template[shadowroot]");
    if (!template) return;
    const host = template.parentElement;
    const shadow = template.ownerDocument.createElement("div");
    const content = (template as HTMLTemplateElement).content;
    const source: ParentNode = content?.childNodes.length ? content : template;
    for (const child of Array.from(source.childNodes)) shadow.appendChild(child);
    template.remove();
    if (!host) continue;
    const light = Array.from(host.childNodes);
    for (const slot of Array.from(shadow.querySelectorAll("slot"))) {
      const name = slot.getAttribute("name");
      const assigned = light.filter((node) => {
        const slotName = node.nodeType === 1 ? (node as Element).getAttribute("slot") : null;
        return name ? slotName === name : !slotName;
      });
      if (assigned.length) slot.replaceWith(...assigned);
      else slot.replaceWith(...Array.from(slot.childNodes));
    }
    for (const node of Array.from(host.childNodes)) node.remove();
    for (const node of Array.from(shadow.childNodes)) host.appendChild(node);
  }
}

/** Parses an HTML fragment and returns a container element holding it. */
export function parseFragment(html: string): Element {
  const document = parseDocument(
    `<!DOCTYPE html><html><body><div id="__root">${html}</div></body></html>`,
  );
  const root = document.getElementById("__root");
  if (!root) throw new Error("Could not parse fragment");
  return root;
}

/** Diagram languages' first words, which tell Mermaid's source from other text in its box. */
const MERMAID =
  /^\s*(?:---\n[\s\S]*?\n---\s*|%%[^\n]*\s*)*(?:graph|flowchart|sequenceDiagram|classDiagram|stateDiagram|erDiagram|gantt|pie|journey|gitGraph|mindmap|timeline|quadrantChart|requirementDiagram|sankey|xychart|block|packet|kanban|architecture|radar|treemap|C4\w+)\b/;

/**
 * Mermaid's diagrams (decision 1060). The source is what an item keeps, and the reader draws it:
 * where a page holds only the source, in the box Mermaid's script looks for, it becomes a code
 * block; where the page holds the drawing beside its source, the drawing goes. A drawing alone
 * stays, out of the `<pre>` it was drawn into.
 */
export function normaliseMermaid(document: Document): void {
  for (const box of Array.from(document.querySelectorAll("pre.mermaid, div.mermaid"))) {
    const drawing = box.querySelector("svg");
    if (drawing) {
      if (box.tagName === "PRE") box.replaceWith(drawing);
      continue;
    }
    const text = box.textContent ?? "";
    if (box.querySelector("div, p, pre") || !MERMAID.test(text)) continue;
    const pre = document.createElement("pre");
    pre.textContent = text;
    pre.setAttribute("data-lang", "mermaid");
    box.replaceWith(pre);
  }
  // GitHub names the language of a diagram's source as no other code block does.
  for (const pre of Array.from(document.querySelectorAll('pre[lang="mermaid"]')))
    pre.setAttribute("data-lang", "mermaid");
  const drawn = "svg.mermaid, svg[aria-roledescription], svg[id^='mermaid']";
  for (const drawing of Array.from(document.querySelectorAll(drawn))) {
    let box = drawing.parentElement;
    for (let up = 0; box && up < 4; up++, box = box.parentElement) {
      const sources = Array.from(box.querySelectorAll("pre"));
      if (!sources.length) continue;
      // The nearest code is its source only where the two are alone together.
      if (
        sources.length === 1 &&
        codeLanguage(sources[0] as Element) === "mermaid" &&
        box.querySelectorAll(drawn).length === 1
      )
        drawing.remove();
      break;
    }
  }
}

/** Tables that hold a listing: Pygments, Rouge, Chroma, highlight.js's plugin, SyntaxHighlighter. */
const CODE_TABLES =
  "table.highlighttable, table.rouge-table, table.lntable, table.hljs-ln, .syntaxhighlighter table";

/** Turns a listing set as a table, a column of numbers beside the code, into the code alone. */
function normaliseCodeTables(document: Document): void {
  // A listing's file name stands in the box an extractor takes for the code: it goes before it.
  for (const name of Array.from(document.querySelectorAll(".highlight .filename"))) {
    const box = name.closest(".highlight");
    if (!box?.querySelector("pre") || name.closest("pre")) continue;
    const label = document.createElement("p");
    label.textContent = name.textContent;
    const row = name.closest("tr");
    (row && !row.querySelector("pre") ? row : name).remove();
    (box.closest("table") ?? box).before(label);
  }
  for (const table of Array.from(document.querySelectorAll(CODE_TABLES))) {
    if (!table.isConnected) continue;
    const rows = Array.from(table.querySelectorAll("tr"));
    const cells = rows.flatMap((row) => {
      const all = Array.from(row.children).filter((cell) => /^T[DH]$/.test(cell.tagName));
      return (
        all.find((cell) =>
          /(?:^|\s)(?:code|rouge-code|hljs-ln-code)(?:\s|$)/.test(cell.className),
        ) ??
        all.at(-1) ??
        []
      );
    });
    const pre = document.createElement("pre");
    const language = [...cells.flatMap((cell) => cell.querySelector("pre") ?? []), table]
      .map(codeLanguage)
      .find(Boolean);
    if (language) pre.setAttribute("data-lang", language);
    pre.textContent = cells.map(codeText).join("\n");
    // A table in a `<pre>` (Rouge, highlight.js) is all that one holds.
    const outer = table.parentElement?.closest("pre");
    if (outer && !language) {
      const named = codeLanguage(outer);
      if (named) pre.setAttribute("data-lang", named);
    }
    (outer ?? table).replaceWith(pre);
  }
}

/**
 * Replaces every code block's markup with its plain text and an explicit language class, so that
 * no extractor can drop highlighted tokens or re-guess the language.
 */
export function normaliseCodeBlocks(document: Document): void {
  normaliseMermaid(document);
  normaliseCodeTables(document);
  // CodeMirror editors (interactive examples) hold code as one element per line.
  for (const content of Array.from(document.querySelectorAll(".cm-content"))) {
    const lines = Array.from(content.querySelectorAll(".cm-line")).map(
      (line) => line.textContent ?? "",
    );
    const pre = document.createElement("pre");
    pre.textContent = lines.join("\n");
    const language =
      content.getAttribute("data-language") ??
      content.closest("[language]")?.getAttribute("language");
    if (language) pre.setAttribute("data-lang", language === "javascript" ? "js" : language);
    (content.closest(".cm-editor") ?? content).replaceWith(pre);
  }
  // Sandpack's examples (react.dev) stand as plain text until a script makes them editors.
  for (const pre of Array.from(document.querySelectorAll("pre.sp-pre-placeholder"))) {
    const language = /\bsp-(javascript|typescript|css|html)\b/.exec(
      pre.parentElement?.getAttribute("class") ?? "",
    )?.[1];
    if (language) pre.setAttribute("data-lang", language === "javascript" ? "js" : language);
  }
  // CodeMirror 5 editors (Kotlin Playground) set each line in its own <pre>, and an empty line
  // holds a zero-width space; a measuring <pre> holds placeholder text.
  for (const content of Array.from(document.querySelectorAll(".CodeMirror-code"))) {
    const editor = content.closest(".CodeMirror");
    if (!editor) continue;
    const lines = Array.from(content.querySelectorAll("pre.CodeMirror-line")).map((line) =>
      (line.textContent ?? "").replace(/​/g, ""),
    );
    const pre = document.createElement("pre");
    pre.textContent = lines.join("\n");
    const language = editor
      .closest(".code-block, .kotlin-playground__wrapper")
      ?.querySelector("code[mode]")
      ?.getAttribute("mode");
    if (language) pre.setAttribute("data-lang", language);
    editor.replaceWith(pre);
  }
  // GitHub sets a file as a table with a line-number cell and a code cell
  // per line.
  for (const table of Array.from(document.querySelectorAll("table.js-file-line-container"))) {
    table.replaceWith(codeOfFile(table, table.getAttribute("data-tagsearch-path") ?? ""));
  }
  // Ace editors (Rust by Example's runnable examples) hold one element per line beside a
  // gutter of line numbers.
  for (const layer of Array.from(document.querySelectorAll(".ace_text-layer"))) {
    const editor = layer.closest(".ace_editor");
    if (!editor) continue;
    const lines = Array.from(layer.querySelectorAll("div.ace_line")).map(
      (line) => line.textContent ?? "",
    );
    editor.textContent = lines.join("\n");
  }
  // Some sites set a code block as a bare <code> in a <figure>, without a <pre>.
  for (const code of Array.from(document.querySelectorAll("figure > code"))) {
    const pre = document.createElement("pre");
    code.replaceWith(pre);
    pre.appendChild(code);
  }
  for (const pre of Array.from(document.querySelectorAll("pre"))) {
    if (pre.parentElement?.closest("pre")) continue;
    // A hidden copy (GitHub Docs keeps one for its copy button) is never shown.
    if (pre.hasAttribute("hidden")) {
      pre.remove();
      continue;
    }
    const language = codeLanguage(pre);
    const text = codeText(pre);
    const code = document.createElement("code");
    code.textContent = text;
    if (language) code.setAttribute("class", `language-${language}`);
    const clean = document.createElement("pre");
    if (language) clean.setAttribute("data-lang", language);
    clean.appendChild(code);
    pre.replaceWith(clean);
  }
}

/**
 * Turns interactive page furniture into plain content before a generic extractor sees it:
 * every tab panel is shown (readers want all variants, such as each language of an example),
 * tab buttons are removed, and note callouts become ordinary divisions so they are not dropped
 * as sidebars.
 */
export function normaliseWidgets(document: Document): void {
  for (const panel of Array.from(document.querySelectorAll('[role="tabpanel"]'))) {
    panel.removeAttribute("hidden");
    panel.removeAttribute("aria-hidden");
  }
  for (const list of Array.from(document.querySelectorAll('[role="tablist"]'))) list.remove();
  // A link that makes a copy of an example to edit is a button ("Fork").
  for (const link of Array.from(
    document.querySelectorAll('a[href*="codesandbox.io/api/v1/sandboxes/define"]'),
  ))
    link.remove();
  // A code block's title bar repeats its language after the file name ("index.jsjs").
  for (const label of Array.from(document.querySelectorAll(".nb-code-title-lang"))) label.remove();
  // Icon-font glyphs (a language logo in a code block's corner) are private-use characters.
  for (const el of Array.from(document.querySelectorAll("span, i"))) {
    const text = el.textContent ?? "";
    if (text && /^[\s\uE000-\uF8FF]+$/u.test(text) && /\S/.test(text)) el.remove();
  }
  // "Next post ↑ / Previous post ↓" links set as a definition list after the article.
  for (const term of Array.from(document.querySelectorAll("dt"))) {
    const text = (term.textContent ?? "").trim();
    if (!/^(next|previous|prev|older|newer)\s+(post|article|entry)\b/i.test(text)) continue;
    const next = term.nextElementSibling;
    if (next?.tagName === "DD") next.remove();
    term.remove();
  }
  // A heading whose words link to itself keeps the words: Defuddle drops such links as
  // permalink marks ("example 3: " in "example 3: www.maths.ox.ac.uk").
  for (const heading of Array.from(
    document.querySelectorAll("h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]"),
  )) {
    for (const link of Array.from(heading.querySelectorAll("a"))) {
      if (link.getAttribute("href") !== `#${heading.getAttribute("id")}`) continue;
      if (!/[\p{L}\p{N}]/u.test(link.textContent ?? "")) continue;
      link.replaceWith(...Array.from(link.childNodes));
    }
  }
  // A code block's file name sits in a header bar that generic extractors drop with the
  // copy button; it becomes a line of its own before the block.
  for (const block of Array.from(document.querySelectorAll("[data-agent-filename]"))) {
    const name = block.getAttribute("data-agent-filename")?.trim();
    if (!name || !block.querySelector("pre")) continue;
    const label = document.createElement("p");
    label.textContent = name;
    block.parentNode?.insertBefore(label, block);
  }
  // A heading that holds blocks (research!rsc puts the byline and date inside its <h1>)
  // keeps only its own text.
  for (const heading of Array.from(document.querySelectorAll("h1, h2, h3"))) {
    const blocks = Array.from(heading.querySelectorAll("div"));
    const own = Array.from(heading.childNodes)
      .filter((node) => node.nodeType === 3)
      .map((node) => node.textContent ?? "")
      .join("");
    if (blocks.length && own.trim()) for (const block of blocks) block.remove();
  }
  // Defuddle drops anything whose id starts with "ad-" as an advert, such as a heading about
  // "Ad-hoc tools".
  for (const el of Array.from(
    document.querySelectorAll("h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]"),
  ))
    if (/^ad-/i.test(el.getAttribute("id") ?? "")) el.removeAttribute("id");
  // Documentation footers: "Edit this page" links to the source repository, a link to the
  // page's llms.txt, and empty "previous next" pagers.
  for (const link of Array.from(document.querySelectorAll("a[href]"))) {
    const href = link.getAttribute("href") ?? "";
    const text = (link.textContent ?? "").trim();
    if (
      (/\/edit\//.test(href) && /^edit\b/i.test(text)) ||
      (/llms\.txt$/.test(href) && text === "llms.txt")
    )
      link.remove();
  }
  for (const el of Array.from(document.querySelectorAll("div, nav"))) {
    if (/^(previous|prev)\s+next$/i.test((el.textContent ?? "").trim())) el.remove();
  }
  // Page furniture: Simon Willison's TIL "Created … · Edit" line, the TypeScript docs' footer
  // (contributors, last updated, load time) and the Pro Git book's edition label.
  for (const el of Array.from(
    document.querySelectorAll(
      "p.created, .bottom-section-content, #page-loaded-time, span.light#edition",
    ),
  ))
    if (!el.matches("p.created") || /^created\b/i.test((el.textContent ?? "").trim())) el.remove();
  // AsciiDoc admonitions (the Pro Git book) are a one-row table: a "Note" label cell and the
  // note's content. The content takes the table's place.
  for (const block of Array.from(document.querySelectorAll("div.admonitionblock"))) {
    const content = block.querySelector("td.content");
    if (!content) continue;
    const div = document.createElement("div");
    for (const child of Array.from(content.childNodes)) div.appendChild(child);
    block.replaceWith(div);
  }
  // Martin Fowler's afterword sits in a box of its own, which Defuddle scores as a link box and
  // drops (its short paragraph holds two links); its paragraphs join the article.
  for (const box of Array.from(document.querySelectorAll("div.appendix")))
    box.replaceWith(...Array.from(box.childNodes));
  // A section that puts its text straight under a heading, outside any paragraph, gets the
  // paragraph: generic extractors take bare text beside block elements for a stray fragment.
  for (const heading of Array.from(document.querySelectorAll("div > h2, div > h3"))) {
    const section = heading.parentElement as Element;
    for (const node of Array.from(section.childNodes)) {
      if (node.nodeType !== 3 || !node.textContent?.trim()) continue;
      const p = document.createElement("p");
      p.textContent = node.textContent.trim();
      node.replaceWith(p);
    }
  }
  // A rendered preview of an example, set beside its code in the same figure, repeats the
  // example's output, not the article (decision 192).
  for (const figure of Array.from(document.querySelectorAll("figure"))) {
    if (!figure.querySelector("pre")) continue;
    for (const child of Array.from(figure.children))
      if (child.classList.contains("not-prose") && !child.querySelector("pre")) child.remove();
  }
  // "Other posts in this series": a heading over a list made only of links to other posts.
  for (const heading of Array.from(document.querySelectorAll("h2, h3, h4"))) {
    const text = (heading.textContent ?? "").trim();
    if (!/^(other|more|related) (posts|articles)\b/i.test(text)) continue;
    const list = heading.nextElementSibling;
    if (!list || !/^(UL|OL)$/.test(list.tagName)) continue;
    const items = Array.from(list.querySelectorAll("li"));
    if (
      items.every((li) => li.textContent?.trim() === li.querySelector("a")?.textContent?.trim())
    ) {
      list.remove();
      heading.remove();
    }
  }
  // Sphinx's permalink marks ("¶") after headings and API entries.
  for (const el of Array.from(document.querySelectorAll("a.headerlink"))) el.remove();
  // Kotlin Playground's bar under a runnable example ("Open in Playground →", "Target: JVM").
  for (const el of Array.from(document.querySelectorAll(".compiler-info"))) el.remove();
  // mdBook repeats the book's name in its menu bar as an <h1>.
  for (const el of Array.from(document.querySelectorAll("h1.menu-title"))) el.remove();
  // A code block's file name set in a span (mdBook's "Filename: src/lib.rs", VitePress's
  // title bar) is dropped by Defuddle; it becomes a paragraph.
  for (const name of Array.from(
    document.querySelectorAll("figure > span.file-name, span.vp-code-block-title-text"),
  )) {
    const label = document.createElement("p");
    for (const child of Array.from(name.childNodes)) label.appendChild(child);
    name.replaceWith(label);
  }
  // The Kubernetes docs name a sample's file in a download link above it, inside the box that
  // extractors replace with the code; the name goes before the box.
  for (const bar of Array.from(document.querySelectorAll(".code-sample > .copy-code-icon"))) {
    const name = bar.querySelector("a[download] > code");
    const sample = bar.parentElement;
    if (!name || !sample) continue;
    const label = document.createElement("p");
    label.appendChild(name);
    sample.before(label);
    bar.remove();
  }
  // Screen-reader-only text is not shown on the page.
  for (const el of Array.from(document.querySelectorAll(".sr-only, .visually-hidden, .a11y-title")))
    el.remove();
  for (const callout of Array.from(document.querySelectorAll(CALLOUTS))) {
    const div = document.createElement("div");
    for (const child of Array.from(callout.childNodes)) div.appendChild(child);
    callout.replaceWith(div);
  }
}

/** Note callouts: Starlight's asides, GitHub Docs' alerts, any element marked as a note. */
const CALLOUTS = '[role="note"], [data-container="alert"], .ghd-alert';

/**
 * Defuddle reads every link to `#footnote…` as a footnote reference and drops what it points at.
 * A footnote's back-link points at the reference mark in the text, so Defuddle drops the
 * paragraph (on docutils pages, the whole section) that holds the mark. Back-links, links whose
 * target is itself an inline reference mark, lose their href: the text keeps its mark.
 */
export function normaliseFootnoteBacklinks(document: Document): void {
  const byId = new Map<string, Element>();
  for (const el of Array.from(document.querySelectorAll("[id]")))
    if (!byId.has(el.id)) byId.set(el.id, el);
  const back = new Set<Element>();
  for (const link of Array.from(document.querySelectorAll('a[href^="#"]'))) {
    const target = byId.get(placeOf(link.getAttribute("href") ?? ""));
    if (target && /^(?:a|sup)$/i.test(target.tagName)) back.add(link);
  }
  carryPlaces(document, back);
}

/** What a page or its script already gives a formula's source for, which Defuddle reads. */
const SOURCED =
  ".MathJax, .MathJax_Display, .MathJax_Preview, mjx-container, .katex, .mwe-math-element";

/**
 * Writes the source of a formula set in MathML alone where Defuddle looks for it. Without one it
 * keeps the formula's letters and drops its structure.
 */
export function normaliseMath(document: Document): void {
  for (const math of Array.from(document.querySelectorAll("math"))) {
    if (math.hasAttribute("data-latex") || math.hasAttribute("data-mw")) continue;
    if (math.querySelector('annotation[encoding="application/x-tex"]') || math.closest(SOURCED))
      continue;
    if (math.parentElement?.querySelector('script[type^="math/tex"]')) continue;
    const latex = mathLatex(math);
    if (latex) math.setAttribute("data-latex", latex);
  }
}

/**
 * Gives every picture the one address it is kept under, so no extractor takes the placeholder or
 * the smallest of several, and gives AMP's pictures and WordPress's captions their plain elements.
 */
export function normalisePictures(document: Document, url: string): void {
  for (const amp of Array.from(document.querySelectorAll("amp-img"))) {
    const img = document.createElement("img");
    for (const name of ["src", "srcset", "alt", "width", "height", "id"]) {
      const value = amp.getAttribute(name);
      if (value !== null) img.setAttribute(name, value);
    }
    amp.replaceWith(img);
  }
  for (const box of Array.from(document.querySelectorAll("div.wp-caption"))) {
    const words = box.querySelector(".wp-caption-text");
    if (!words || !box.querySelector("img") || box.closest("figure")) continue;
    const figure = document.createElement("figure");
    const caption = document.createElement("figcaption");
    caption.append(...Array.from(words.childNodes));
    words.remove();
    figure.append(...Array.from(box.childNodes), caption);
    box.replaceWith(figure);
  }
  for (const img of Array.from(document.querySelectorAll("img"))) {
    const address = pictureAddress(img, url);
    if (!address) continue;
    img.setAttribute("src", address);
    for (const name of ["srcset", ...LATE, ...LATE_SETS]) img.removeAttribute(name);
    const picture = img.parentElement;
    if (picture?.tagName === "PICTURE") picture.replaceWith(img);
  }
}

/** Removes what its own style hides and Defuddle does not know as hidden. */
function removeUnseen(document: Document): void {
  for (const el of Array.from(document.querySelectorAll("body [style]")))
    if (isHiddenByStyle(el) && !/display\s*:|visibility\s*:/i.test(el.getAttribute("style") ?? ""))
      el.remove();
}

export interface LinkedMedia {
  type: "video" | "audio";
  name: string;
  contentUrl: string | null;
}

/** The JSON-LD types of an episode, whose recording is its `audio` or `associatedMedia`. */
const EPISODES = ["PodcastEpisode", "RadioEpisode", "Episode"];

/**
 * VideoObject and AudioObject entries of the page's JSON-LD, at the top level or in a graph, and
 * the recording an episode names as its `audio` or `associatedMedia`: that one seldom has a name
 * of its own, so it goes by its episode's (#515).
 */
function linkedMedia(document: Document): LinkedMedia[] {
  const found: LinkedMedia[] = [];
  const typeOf = (entry: Record<string, unknown>) => {
    const types = ([] as unknown[]).concat(entry["@type"] ?? []);
    return types.includes("VideoObject") ? "video" : types.includes("AudioObject") ? "audio" : null;
  };
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    const entry = node as Record<string, unknown>;
    if (Array.isArray(entry["@graph"])) visit(entry["@graph"]);
    const type = typeOf(entry);
    if (type && typeof entry.name === "string")
      found.push({
        type,
        name: entry.name,
        contentUrl: typeof entry.contentUrl === "string" ? entry.contentUrl : null,
      });
    const types = ([] as unknown[]).concat(entry["@type"] ?? []);
    if (typeof entry.name !== "string" || !EPISODES.some((episode) => types.includes(episode)))
      return;
    for (const held of ([] as unknown[]).concat(entry.audio ?? [], entry.associatedMedia ?? [])) {
      if (!held || typeof held !== "object") continue;
      const recording = held as Record<string, unknown>;
      // It goes by its episode's name, which is what tells that the page is that episode's: its
      // own is often a file's name. One that names no file would make the page an episode with
      // nothing to play, so it is left out.
      if (typeOf(recording) !== "audio" || typeof recording.contentUrl !== "string") continue;
      found.push({ type: "audio", name: entry.name, contentUrl: recording.contentUrl });
    }
  };
  for (const script of Array.from(
    document.querySelectorAll('script[type="application/ld+json"]'),
  )) {
    try {
      visit(JSON.parse(script.textContent ?? ""));
    } catch {
      // A page's broken JSON-LD is ignored.
    }
  }
  return found;
}

/** Text compared without case, punctuation or spacing ("Bill Gates’s" and "Bill Gates's"). */
function comparable(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * The video or episode a page is the page of: JSON-LD media named with the page's own title (an
 * article that merely embeds a clip names the clip, not itself; decision 470).
 */
export function ownMedia(document: Document): LinkedMedia[] {
  const meta = (property: string) =>
    document
      .querySelector(`meta[property="${property}"], meta[name="${property}"]`)
      ?.getAttribute("content");
  const headings = [
    document.querySelector("h1")?.textContent ?? "",
    meta("og:title") ?? "",
    document.querySelector("title")?.textContent ?? "",
  ]
    .map(comparable)
    .filter((text) => text.length > 0);
  return linkedMedia(document).filter((media) => {
    const name = comparable(media.name);
    return name.length >= 8 && headings.some((heading) => heading.includes(name));
  });
}

/** Ad slot labels news sites print where an ad loads ("Advertisement", "Skip advertisement"). */
const AD_LABEL = /^(skip\s+)?advertisement$/i;

/**
 * What platforms set into a text of their own making: DEV's adverts, the icon of the site on a
 * link card (Discourse, DEV), and the face beside a name in a quote on Discourse.
 */
const SET_IN = [
  ".js-billboard",
  ".body-billboard-container",
  "aside.onebox img.site-icon",
  "aside.quote > .title img.avatar",
  ".c-embed img.c-embed__favicon",
].join(", ");

/** The most text a media player's figure holds outside its caption. */
const MAX_PLAYER_TEXT = 120;

/**
 * Removes furniture that generic extractors keep on news pages: the labels of ad slots (on a
 * long page, one every few paragraphs) and, on the page of a video or an episode, figures that
 * hold only its player, whose caption repeats the page's description (the player is the item's
 * media, not its text).
 */
export function removeNewsFurniture(document: Document, url?: string): void {
  for (const el of Array.from(document.querySelectorAll(SET_IN))) el.remove();
  for (const el of Array.from(document.querySelectorAll("p, a, span, div"))) {
    if (!el.isConnected || el.children.length > 0) continue;
    if (AD_LABEL.test((el.textContent ?? "").replace(/\s+/g, " ").trim())) el.remove();
  }
  // Players are taken out only on the page of a video or an episode, where the player is the
  // item's media; an article that embeds a clip keeps it and its caption.
  const ogType = document.querySelector('meta[property="og:type"]')?.getAttribute("content") ?? "";
  const own = ownMedia(document);
  if (!/^video/i.test(ogType) && own.length === 0) {
    removeMainPlayer(document, own, false, url);
    return;
  }
  let gone = false;
  for (const figure of Array.from(document.querySelectorAll("figure"))) {
    if (figure.querySelector("img, picture, svg, table, pre, math, blockquote")) continue;
    // A player's own text is a label or two ("Video", the title, "Listen · 64 min"); a figure
    // with more text than that outside its caption holds content, whatever its classes say.
    let own = 0;
    for (const child of Array.from(figure.children))
      if (child.tagName !== "FIGCAPTION") own += (child.textContent ?? "").trim().length;
    if (own > MAX_PLAYER_TEXT) continue;
    const player =
      figure.querySelector('video, audio, button[aria-label^="Play" i], button[title^="Play" i]') ??
      Array.from(figure.querySelectorAll("*")).find((el) =>
        /-(player|betamax|video|audio)\b/i.test(el.tagName),
      );
    // Its caption goes too: on news pages it repeats the standfirst and credits the video.
    if (player) {
      figure.remove();
      gone = true;
    }
  }
  removeMainPlayer(document, own, gone, url);
}

/**
 * On the page of a video or an episode the main player is the item's own, so the body does not
 * repeat it: every player of a file the page names as its own goes, and else the first one of
 * the page's kind (unless its figure already went, `gone`). The others are part of the text.
 */
function removeMainPlayer(
  document: Document,
  own: LinkedMedia[],
  gone: boolean,
  url = "https://page.invalid/",
): void {
  const metas = (...properties: string[]) =>
    properties.flatMap((property) => {
      const content = document
        .querySelector(`meta[property="${property}"], meta[name="${property}"]`)
        ?.getAttribute("content");
      return content ? [content] : [];
    });
  const audio = metas("og:audio", "og:audio:url", "og:audio:secure_url");
  // The same order as `findMedia`, which decides what the item is.
  const kind = audio.length
    ? "audio"
    : metas("og:type").some((type) => /^video/i.test(type)) ||
        own.some((media) => media.type === "video")
      ? "video"
      : own.length
        ? "audio"
        : null;
  if (!kind) return;
  /** An address as a player would be given it: a platform's player as the page of its video. */
  const address = (value: string) => {
    try {
      const { href } = new URL(value, url);
      const video = platformVideo(href);
      return video ? platformVideoPage(video) : href;
    } catch {
      return value;
    }
  };
  const named = new Set(
    [
      ...audio,
      ...metas("og:video", "og:video:url", "og:video:secure_url"),
      ...own.flatMap((media) => media.contentUrl ?? []),
    ].map(address),
  );
  let first: Element | null = null;
  for (const el of Array.from(document.querySelectorAll(EMBEDDED))) {
    if (el.closest("noscript, template")) continue;
    const block = embeddedBlock(el, url);
    // A video fed by a script comes back as its poster, and is a player all the same.
    const type = block?.type === "image" ? "video" : block?.type;
    if (type !== "video" && type !== "audio") continue;
    if (block && "src" in block && named.has(block.src)) {
      el.remove();
      if (type === kind) gone = true;
    } else if (type === kind) first ??= el;
  }
  if (!gone) first?.remove();
}

/** Who a quotation is by stands in a `<footer>` of it, which extractors take for the page's own. */
function keepAttributions(document: Document): void {
  for (const footer of Array.from(document.querySelectorAll("blockquote footer, figure footer"))) {
    const line = document.createElement(footer.querySelector("p, div, ul, ol") ? "div" : "p");
    line.append(...Array.from(footer.childNodes));
    footer.replaceWith(line);
  }
}

/** Every normalisation a generic extractor's input gets; `url` is the page's address. */
export function prepareForExtraction(document: Document, url?: string): void {
  removeNewsFurniture(document, url);
  normaliseMermaid(document);
  normaliseEmbeds(document);
  standInForEmbedded(document);
  if (url) normalisePictures(document, url);
  removeUnseen(document);
  normaliseMath(document);
  writeTicks(document);
  keepAttributions(document);
  normaliseFootnoteBacklinks(document);
  normaliseWidgets(document);
  normaliseCodeBlocks(document);
}
