import type { Block, Inline, Mark, TableRow } from "@library/schema";
import { EMBEDDED, embeddedBlock, isEmbedded } from "./embedded";
import { mathmlToLatex } from "./mathml";

/**
 * Converts cleaned article HTML into canonical blocks.
 * Works on any DOM implementation (the browser, linkedom on the server).
 */

const SKIP = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "button",
  "input",
  "select",
  "textarea",
  "iframe",
  "object",
  "canvas",
  "video",
  "audio",
  "form",
  "nav",
  "head",
  "link",
  "meta",
]);

const BLOCK_TAGS = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "pre",
  "ul",
  "ol",
  "blockquote",
  "figure",
  "table",
  "dl",
  "dt",
  "dd",
  "div",
  "section",
  "article",
  "main",
  "header",
  "footer",
  "aside",
  "details",
  "summary",
  "hr",
  "li",
  "figcaption",
  "center",
  "address",
  "body",
  "html",
  "tbody",
  "thead",
  "tr",
]);

const MARKS: Record<string, Mark> = {
  strong: "bold",
  b: "bold",
  em: "italic",
  i: "italic",
  cite: "italic",
  code: "code",
  kbd: "code",
  samp: "code",
  tt: "code",
  var: "italic",
  s: "strike",
  del: "strike",
  strike: "strike",
  sub: "sub",
  sup: "sup",
};

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

function tag(el: Element): string {
  return el.tagName.toLowerCase();
}

function isBlockElement(el: Element): boolean {
  const name = tag(el);
  if (BLOCK_TAGS.has(name)) return true;
  if (name === "img") return true;
  if (name === "math") return isDisplayMath(el);
  return false;
}

function containsBlock(el: Element): boolean {
  for (const child of Array.from(el.children)) {
    if (SKIP.has(tag(child))) continue;
    if (isBlockElement(child) || containsBlock(child)) return true;
  }
  return false;
}

/**
 * LaTeX for a MathML element: Defuddle's data-latex, a TeX annotation, alttext, or LaTeX converted
 * from the MathML itself.
 */
export function mathLatex(el: Element): string {
  const latex =
    (el.getAttribute("data-latex") || null) ??
    wikiMath(el)?.latex ??
    el.querySelector('annotation[encoding="application/x-tex"]')?.textContent ??
    (el.getAttribute("alttext") || null) ??
    (tag(el) === "math" && el.children.length ? mathmlToLatex(el) : el.textContent) ??
    "";
  return stripDisplayStyle(latex.trim());
}

/** MediaWiki keeps the TeX source in `data-mw`. */
function wikiMath(el: Element): { latex: string; display: boolean } | null {
  const raw = el.getAttribute("data-mw");
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as { attrs?: { display?: string }; body?: { extsrc?: string } };
    if (typeof data.body?.extsrc !== "string") return null;
    return { latex: data.body.extsrc, display: data.attrs?.display === "block" };
  } catch {
    return null;
  }
}

/** Whether a math element is display math rather than inline. */
export function isDisplayMath(el: Element): boolean {
  return (
    el.getAttribute("display") === "block" ||
    wikiMath(el)?.display === true ||
    /(?:^|\s)mwe-math-element-block(?:\s|$)/.test(el.getAttribute("class") ?? "")
  );
}

/** `{\displaystyle x}` and `\displaystyle{x}` only set the rendering style; the formula is `x`. */
function stripDisplayStyle(latex: string): string {
  const match =
    /^\{\\(?:displaystyle|textstyle)\s*([\s\S]*)\}$/.exec(latex) ??
    /^\\(?:displaystyle|textstyle)\s*\{([\s\S]*)\}$/.exec(latex);
  // `{\displaystyle a} + {\displaystyle b}` matches too, but its inside is not one group.
  return (match?.[1] !== undefined && balanced(match[1]) ? match[1] : latex).trim();
}

/** Whether every brace in a formula closes inside it (`\{` and `\}` are literal braces). */
function balanced(latex: string): boolean {
  let depth = 0;
  for (let i = 0; i < latex.length; i++) {
    const char = latex[i];
    if (char === "\\") i++;
    else if (char === "{") depth++;
    else if (char === "}" && --depth < 0) return false;
  }
  return depth === 0;
}

/** Language label of a code block, from the usual class and attribute conventions. */
export function codeLanguage(pre: Element): string | null {
  const candidates: Element[] = [pre];
  const code = pre.querySelector("code");
  if (code) candidates.push(code);
  // Wrappers carry the label too: Sphinx puts it two levels up (`highlight-python3 > highlight > pre`).
  for (let el = pre.parentElement, depth = 0; el && depth < 3; el = el.parentElement, depth++)
    candidates.push(el);
  for (const el of candidates) {
    // A label that names no language (`highlight-default`) leaves the other candidates to look at.
    const data = el.getAttribute("data-lang") ?? el.getAttribute("data-language");
    const fromData = data ? normaliseLanguage(data) : null;
    if (fromData) return fromData;
    const cls = el.getAttribute("class") ?? "";
    const match =
      /(?:^|\s)(?:(?:language|lang|highlight-source|highlight-text|mw-highlight-lang|highlight)-|brush:\s*)([\w+#.-]+)/.exec(
        cls,
      );
    const fromClass = match?.[1] ? normaliseLanguage(match[1]) : null;
    if (fromClass) return fromClass;
  }
  // Shiki writes the label as the first element of the block.
  const label = Array.from(pre.children).find((el) => hasClass(el, "language-id"))?.textContent;
  if (label) return normaliseLanguage(label);
  return null;
}

function normaliseLanguage(value: string): string | null {
  const lang = value.trim().toLowerCase();
  // Sphinx's `highlight-default` names no language, nor does a `highlight-wrapper` box.
  if (!lang || ["none", "plaintext", "nohighlight", "default", "wrapper"].includes(lang))
    return null;
  // GitHub's grammar scopes name a dialect after the language ("html-basic").
  return lang.replace(/-basic$/, "");
}

/**
 * Code-block furniture that is not code: Shiki's language label, Twoslash's error echo and
 * playground link, line-number gutters.
 */
const CODE_FURNITURE = [
  "language-id",
  "error-behind",
  "playground-link",
  "twoslash-popup-container",
  "twoslash-popover",
  // Twoslash query results ("let x: number") printed under a line.
  "meta-line",
  "line-numbers-rows",
  "lineno",
  "linenos",
];

function hasClass(el: Element, name: string): boolean {
  return ` ${el.getAttribute("class") ?? ""} `.replace(/\s+/g, " ").includes(` ${name} `);
}

/** Whether an element holds one line of code (Shiki, Sandpack, CodeMirror), shown as a block. */
function isCodeLine(el: Element): boolean {
  return (el.getAttribute("class") ?? "")
    .split(/\s+/)
    .some((cls) => cls === "line" || cls.endsWith("-line"));
}

/**
 * Text of a code block with line breaks and indentation kept exactly. Trailing spaces on a line
 * are not shown, so they are dropped. Some highlighters (Shiki in Tailwind's and TypeScript's
 * docs) hold each line in an element shown as a block, with no line break in the text: those
 * lines are joined with line breaks.
 */
export function codeText(pre: Element): string {
  const plain = rawCodeText(pre, false);
  const lines = plain.includes("\n") ? plain : rawCodeText(pre, true);
  return lines
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/^\n/, "")
    .replace(/\s+$/, "");
}

function rawCodeText(pre: Element, blockLines: boolean): string {
  let out = "";
  const twoslash = hasClass(pre, "twoslash");
  const walk = (node: Node) => {
    if (node.nodeType === TEXT_NODE) {
      out += node.textContent ?? "";
      return;
    }
    if (node.nodeType !== ELEMENT_NODE) return;
    const el = node as Element;
    const name = tag(el);
    if (name === "br") {
      out += "\n";
      return;
    }
    if (name === "button" || name === "style" || name === "script") return;
    // mdBook hides "boring" setup lines of runnable examples.
    if (hasClass(el, "boring")) return;
    if (CODE_FURNITURE.some((cls) => hasClass(el, cls))) return;
    // Twoslash prints compiler errors between the lines of its examples.
    if (twoslash && hasClass(el, "error")) return;
    const line = blockLines && el !== pre && isCodeLine(el);
    if (line && out) out += "\n";
    for (const child of Array.from(el.childNodes)) walk(child);
  };
  walk(pre);
  return out;
}

class InlineBuilder {
  parts: Inline[] = [];

  text(value: string, marks: Mark[], href: string | undefined) {
    if (!value) return;
    // A text node that is only a newline is white space; a line break comes from lineBreak().
    if (value === "\n" && !marks.includes("code")) value = " ";
    const last = this.parts.at(-1);
    if (
      last &&
      "text" in last &&
      sameMarks(last.marks ?? [], marks) &&
      last.href === href &&
      !value.startsWith("\n") &&
      !last.text.endsWith("\n")
    ) {
      last.text += value;
      return;
    }
    const part: Inline = { text: value };
    if (marks.length) part.marks = [...marks];
    if (href) part.href = href;
    this.parts.push(part);
  }

  lineBreak(marks: Mark[], href: string | undefined) {
    const part: Inline = { text: "\n" };
    if (marks.length) part.marks = [...marks];
    if (href) part.href = href;
    this.parts.push(part);
  }

  math(latex: string) {
    if (latex) this.parts.push({ math: latex });
  }

  /** Collapses whitespace as a browser renders it, except inside code marks. */
  finish(): Inline[] {
    const result: Inline[] = [];
    let previousEndsWithSpace = true;
    for (const part of this.parts) {
      if ("math" in part) {
        result.push(part);
        previousEndsWithSpace = false;
        continue;
      }
      let text = part.text;
      if (text === "\n") {
        result.push(part);
        previousEndsWithSpace = true;
        continue;
      }
      text = text.replace(/[ \t\n\r\f]+/g, " ");
      if (previousEndsWithSpace) text = text.replace(/^ /, "");
      if (!text) continue;
      previousEndsWithSpace = text.endsWith(" ");
      result.push({ ...part, text });
    }
    // A line break before any text shows nothing.
    while (result[0] && "text" in result[0] && result[0].text === "\n") result.shift();
    // Trim the end.
    while (result.length) {
      const last = result.at(-1);
      if (!last || "math" in last) break;
      const trimmed = last.text === "\n" ? "" : last.text.replace(/ $/, "");
      if (trimmed) {
        result[result.length - 1] = { ...last, text: trimmed };
        break;
      }
      result.pop();
    }
    return result;
  }
}

/** Two consecutive line breaks (`<br><br>`) separate paragraphs on many hand-written pages. */
function splitOnBlankLines(content: Inline[]): Inline[][] {
  const paragraphs: Inline[][] = [[]];
  let breaks = 0;
  for (const part of content) {
    const isBreak = "text" in part && part.text === "\n";
    if (isBreak) {
      breaks++;
      continue;
    }
    const current = paragraphs.at(-1) ?? [];
    if (breaks >= 2 && current.length) paragraphs.push([]);
    else if (breaks === 1 && current.length) current.push({ text: "\n" });
    breaks = 0;
    (paragraphs.at(-1) ?? []).push(part);
  }
  return paragraphs.map((paragraph) => {
    const first = paragraph[0];
    if (first && "text" in first) paragraph[0] = { ...first, text: first.text.replace(/^ /, "") };
    return paragraph;
  });
}

function sameMarks(a: Mark[], b: Mark[]): boolean {
  return a.length === b.length && a.every((mark, i) => mark === b[i]);
}

function hasText(content: Inline[]): boolean {
  return content.some((part) => ("math" in part ? part.math.length > 0 : part.text.trim() !== ""));
}

function absoluteUrl(value: string | null, base: string | undefined): string | undefined {
  if (!value) return undefined;
  if (value.startsWith("#")) return undefined;
  try {
    const url = new URL(value, base);
    // Only links a reader can follow safely; javascript:, data: and the like are dropped.
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

export interface ConvertOptions {
  /** Page URL, used to resolve relative links and image sources. */
  baseUrl?: string | undefined;
}

/** Converts the children of `root` to blocks. */
export function htmlToBlocks(root: Element, options: ConvertOptions = {}): Block[] {
  const converter = new Converter(options.baseUrl);
  converter.children(root);
  converter.flush();
  return converter.blocks;
}

class Converter {
  blocks: Block[] = [];
  private inline = new InlineBuilder();
  private trailingMedia: Block[] = [];

  constructor(private readonly baseUrl: string | undefined) {}

  flush() {
    for (const content of splitOnBlankLines(this.inline.finish()))
      if (hasText(content)) this.blocks.push({ type: "paragraph", content });
    this.inline = new InlineBuilder();
    this.blocks.push(...this.trailingMedia);
    this.trailingMedia = [];
  }

  children(el: Element) {
    for (const child of Array.from(el.childNodes)) this.node(child, [], undefined);
  }

  private node(node: Node, marks: Mark[], href: string | undefined) {
    if (node.nodeType === TEXT_NODE) {
      this.inline.text(node.textContent ?? "", marks, href);
      return;
    }
    if (node.nodeType !== ELEMENT_NODE) return;
    const el = node as Element;
    const name = tag(el);
    if (isEmbedded(el)) {
      // It stands after the words around it, as a picture does; a frame of no known site, and what
      // a player shows a browser that cannot play it, leave nothing.
      const block = embeddedBlock(el, this.baseUrl);
      if (block) this.trailingMedia.push(block);
      return;
    }
    if (SKIP.has(name)) return;
    if (el.getAttribute("hidden") !== null || el.getAttribute("aria-hidden") === "true") {
      if (name !== "math" && !el.querySelector("math")) return;
    }

    if (name === "br") {
      this.inline.lineBreak(marks, href);
      return;
    }
    if (name === "math") {
      if (isDisplayMath(el)) {
        this.flush();
        const latex = mathLatex(el);
        if (latex) this.blocks.push({ type: "math", latex });
      } else {
        this.inline.math(mathLatex(el));
      }
      return;
    }
    if (name === "img") {
      const image = this.image(el);
      if (image) this.trailingMedia.push(image);
      return;
    }
    if (name === "picture") {
      const img = el.querySelector("img");
      if (img) this.node(img, marks, href);
      return;
    }

    if (
      !isBlockElement(el) &&
      !(name === "span" || name === "a" || MARKS[name]) &&
      containsBlock(el)
    ) {
      // Unknown wrapper that holds blocks: treat it as a container.
      this.flush();
      this.children(el);
      this.flush();
      return;
    }

    if (!isBlockElement(el)) {
      if ((name === "a" || name === "span" || MARKS[name]) && containsBlock(el)) {
        this.flush();
        this.children(el);
        this.flush();
        return;
      }
      const mark = MARKS[name];
      const nextMarks = mark && !marks.includes(mark) ? [...marks, mark] : marks;
      const nextHref =
        name === "a" ? (absoluteUrl(el.getAttribute("href"), this.baseUrl) ?? href) : href;
      for (const child of Array.from(el.childNodes)) this.node(child, nextMarks, nextHref);
      return;
    }

    this.flush();
    this.block(el, name);
  }

  private block(el: Element, name: string) {
    switch (name) {
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6": {
        const content = inlineContent(el, this.baseUrl);
        if (hasText(content)) {
          const level = Number(name[1]) as 1 | 2 | 3 | 4 | 5 | 6;
          this.blocks.push({ type: "heading", level, content });
        }
        return;
      }
      case "pre": {
        const text = codeText(el);
        if (text.trim()) this.blocks.push({ type: "code", language: codeLanguage(el), text });
        return;
      }
      case "ul":
      case "ol": {
        const items: Block[][] = [];
        for (const li of Array.from(el.children)) {
          if (tag(li) !== "li") {
            if (tag(li) === "ul" || tag(li) === "ol") {
              const nested = htmlToBlocks(wrap(li), { baseUrl: this.baseUrl });
              const last = items.at(-1);
              if (last) last.push(...nested);
              else items.push(nested);
            }
            continue;
          }
          const blocks = htmlToBlocks(li, { baseUrl: this.baseUrl });
          if (blocks.length) items.push(blocks);
        }
        if (items.length) {
          const list: Block = { type: "list", ordered: name === "ol", items };
          const start = Number(el.getAttribute("start"));
          if (name === "ol" && Number.isInteger(start) && start !== 1 && el.getAttribute("start"))
            list.start = start;
          this.blocks.push(list);
        }
        return;
      }
      case "blockquote": {
        const blocks = htmlToBlocks(el, { baseUrl: this.baseUrl });
        if (blocks.length) this.blocks.push({ type: "quote", blocks });
        return;
      }
      case "figure": {
        if (this.playerFigure(el)) return;
        const img = el.querySelector("img");
        const hasOther = el.querySelector("pre, table, math, p, ul, ol, blockquote");
        if (img && !hasOther) {
          const image = this.image(img);
          const caption = el.querySelector("figcaption");
          if (image && image.type === "image") {
            if (caption) {
              const content = inlineContent(caption, this.baseUrl);
              if (hasText(content)) image.caption = content;
            }
            this.blocks.push(image);
          }
          return;
        }
        this.children(el);
        this.flush();
        return;
      }
      case "table": {
        // A table's caption is its title: kept as a paragraph before it.
        const caption = Array.from(el.children).find((child) => tag(child) === "caption");
        const title = caption ? inlineContent(caption, this.baseUrl) : [];
        if (hasText(title)) this.blocks.push({ type: "paragraph", content: title });
        const table = this.table(el);
        if (table) this.blocks.push(table);
        return;
      }
      case "dt": {
        const content = inlineContent(el, this.baseUrl);
        if (hasText(content)) {
          this.blocks.push({
            type: "paragraph",
            content: content.map((part) =>
              "math" in part
                ? part
                : { ...part, marks: [...new Set<Mark>(["bold", ...(part.marks ?? [])])] },
            ),
          });
        }
        return;
      }
      case "hr":
        return;
      default:
        this.children(el);
        this.flush();
    }
  }

  /**
   * A figure of players or drawings: their blocks, the last with the figure's caption. False for a figure
   * without one, or with more than players, pictures and a caption in it.
   */
  private playerFigure(el: Element): boolean {
    const caption = el.querySelector("figcaption");
    const parts = Array.from(el.querySelectorAll(`img, svg, ${EMBEDDED}`)).filter(
      // What is inside a player is for a browser that cannot play it.
      (part) =>
        !part.parentElement?.closest(`svg, ${EMBEDDED}`) &&
        !caption?.contains(part) &&
        (tag(part) !== "svg" || isEmbedded(part)),
    );
    if (!parts.some(isEmbedded)) return false;
    const other = Array.from(el.querySelectorAll("pre, table, math, p, ul, ol, blockquote")).some(
      (part) => !part.closest(`svg, ${EMBEDDED}`) && !caption?.contains(part),
    );
    if (other) return false;
    const blocks = parts.flatMap(
      (part) => (isEmbedded(part) ? embeddedBlock(part, this.baseUrl) : this.image(part)) ?? [],
    );
    const last = blocks.at(-1);
    // A drawing too large to keep leaves its figure's words.
    if (!last && parts.some((part) => tag(part) === "svg")) return false;
    const content = caption ? inlineContent(caption, this.baseUrl) : [];
    if (hasText(content)) {
      if (last?.type === "video" || last?.type === "audio" || last?.type === "image")
        last.caption = content;
      // A frame that leaves nothing, or a card that has no caption of its own.
      else if (last) blocks.push({ type: "paragraph", content });
    }
    this.blocks.push(...blocks);
    return true;
  }

  private image(el: Element): Block | null {
    // A lazy-loaded image's `src` is empty or a `data:` placeholder; the picture is further on.
    const url = [
      el.getAttribute("src"),
      el.getAttribute("data-src"),
      ...srcsetUrls(el.getAttribute("srcset") ?? ""),
    ]
      .map((src) => absoluteUrl(src?.trim() || null, this.baseUrl))
      .find((src) => src && !src.startsWith("data:"));
    if (!url || isBadge(url)) return null;
    return { type: "image", src: url, alt: (el.getAttribute("alt") ?? "").trim() };
  }

  private table(el: Element): Block | null {
    const rows: TableRow[] = [];
    for (const tr of Array.from(el.querySelectorAll("tr"))) {
      if (tr.closest("table") !== el) continue;
      const cells = Array.from(tr.children)
        .filter((cell) => tag(cell) === "td" || tag(cell) === "th")
        .map((cell) => ({
          header: tag(cell) === "th",
          content: inlineContent(cell, this.baseUrl, true),
        }));
      if (cells.some((cell) => hasText(cell.content))) rows.push({ cells });
    }
    if (!rows.length) return null;
    // A one-cell layout table is not a table.
    if (rows.every((row) => row.cells.length === 1)) {
      const blocks = htmlToBlocks(el, { baseUrl: this.baseUrl });
      this.blocks.push(...blocks);
      return null;
    }
    return { type: "table", rows };
  }
}

function wrap(el: Element): Element {
  const holder = el.ownerDocument.createElement("div");
  holder.appendChild(el.cloneNode(true));
  return holder;
}

/**
 * The addresses in a `srcset`, in order, as the HTML standard splits it: an address runs to the
 * next whitespace (so a `data:` address keeps its commas), a comma ending it ends its candidate,
 * and a descriptor (`2x`, `640w`) runs to the next comma.
 */
export function srcsetUrls(srcset: string): string[] {
  const urls: string[] = [];
  let rest = srcset;
  for (;;) {
    rest = rest.replace(/^[\s,]+/, "");
    const url = /^\S+/.exec(rest)?.[0];
    if (!url) return urls;
    rest = rest.slice(url.length);
    if (url.endsWith(",")) urls.push(url.replace(/,+$/, ""));
    else {
      urls.push(url);
      const comma = rest.indexOf(",");
      rest = comma < 0 ? "" : rest.slice(comma + 1);
    }
  }
}

/** Inline content of an element, flattening any blocks inside it to text with line breaks. */
export function inlineContent(el: Element, baseUrl?: string, flattenBlocks = false): Inline[] {
  const builder = new InlineBuilder();
  const walk = (node: Node, marks: Mark[], href: string | undefined) => {
    if (node.nodeType === TEXT_NODE) {
      builder.text(node.textContent ?? "", marks, href);
      return;
    }
    if (node.nodeType !== ELEMENT_NODE) return;
    const child = node as Element;
    const name = tag(child);
    if (SKIP.has(name)) return;
    // Hidden text is not read: KaTeX's `aria-hidden` rendering repeats the formula as glyphs.
    if (child.hasAttribute("hidden") || child.getAttribute("aria-hidden") === "true") return;
    if (name === "br") return builder.lineBreak(marks, href);
    if (name === "math") return builder.math(mathLatex(child));
    if (name === "img") return;
    if (name === "pre") {
      builder.text(codeText(child), [...marks, "code"], href);
      return;
    }
    const mark = MARKS[name];
    const nextMarks = mark && !marks.includes(mark) ? [...marks, mark] : marks;
    const nextHref =
      name === "a" ? (absoluteUrl(child.getAttribute("href"), baseUrl) ?? href) : href;
    const isBlock = flattenBlocks && isBlockElement(child) && name !== "span";
    if (isBlock) builder.text(" ", marks, href);
    for (const grandchild of Array.from(child.childNodes)) walk(grandchild, nextMarks, nextHref);
    if (isBlock) builder.text(" ", marks, href);
  };
  for (const child of Array.from(el.childNodes)) walk(child, [], undefined);
  return builder.finish();
}

/** Code hosts and CI services, whose `badge.svg`-style paths are status badges. */
const CODE_HOSTS = new Set([
  "github.com",
  "gitlab.com",
  "codeberg.org",
  "travis-ci.org",
  "travis-ci.com",
  "app.travis-ci.com",
  "circleci.com",
  "dl.circleci.com",
  "codecov.io",
  "coveralls.io",
  "ci.appveyor.com",
  "api.netlify.com",
  "readthedocs.org",
]);

/** Hosts that serve only status badges. */
const BADGE_HOSTS = new Set([
  "img.shields.io",
  "shields.io",
  "badgen.net",
  "flat.badgen.net",
  "badge.fury.io",
]);

/**
 * A status badge (build, version, coverage) in a README's header row: an image that says nothing
 * about the page and often does not load in the reader, so it is dropped (issue #105).
 */
export function isBadge(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (BADGE_HOSTS.has(parsed.hostname)) return true;
  // A path like `/badge.svg` is a badge only on code hosts and CI services; elsewhere it can be a
  // real picture (an award in an article).
  return (
    CODE_HOSTS.has(parsed.hostname) && /(^|\/)badges?(\.svg|\.png|\/|$)/i.test(parsed.pathname)
  );
}
