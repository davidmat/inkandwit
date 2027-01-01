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

/** `known` keeps each answer while one tree is read: every level asks for all that is below it. */
function containsBlock(el: Element, known: WeakMap<Element, boolean>): boolean {
  const before = known.get(el);
  if (before !== undefined) return before;
  const contains = Array.from(el.children).some(
    (child) => !SKIP.has(tag(child)) && (isBlockElement(child) || containsBlock(child, known)),
  );
  known.set(el, contains);
  return contains;
}

/** The most text that counts as hidden where its style only makes it too faint or small to see. */
const MAX_UNSEEN = 1000;

/**
 * Whether an element's own style keeps it from being seen: an e-mail's first line for the inbox, a
 * counter's picture, words meant for a machine. What a page's stylesheet hides cannot be told here.
 */
export function isHiddenByStyle(el: Element): boolean {
  const style = el.getAttribute("style");
  // Of the panels of a row of tabs one is shown, and all are read.
  if (!style || el.getAttribute("role") === "tabpanel") return false;
  if (/(?:^|[;\s])(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(style)) return true;
  // A whole article may wait see-through or folded for a script: only a few words are meant unseen.
  if ((el.textContent ?? "").length > MAX_UNSEEN) return false;
  // A picture, or a box that will fade in, starts see-through and is shown by a script.
  if (
    /(?:^|[;\s])opacity\s*:\s*0(?:\.0*)?\s*(?:;|!|$)/i.test(style) &&
    !/(?:transition|transform|animation|will-change)\s*:/i.test(style) &&
    !holdsPicture(el)
  )
    return true;
  if (
    /(?:^|[;\s])(?:max-)?height\s*:\s*0(?:px|em|rem|%)?\s*(?:;|!|$)/i.test(style) &&
    /(?:^|[;\s])overflow\s*:\s*hidden/i.test(style)
  )
    return true;
  // Newsletters set it on a whole column to close the gaps in it, and give each part its own size.
  return (
    /(?:^|[;\s])font-size\s*:\s*0(?:px|pt|em|rem|%)?\s*(?:;|!|$)/i.test(style) &&
    !holdsPicture(el) &&
    !el.querySelector('[style*="font"]')
  );
}

function holdsPicture(el: Element): boolean {
  return tag(el) === "img" || el.querySelector("img") !== null;
}

/** Whether an element is left unread because it is hidden; a formula's MathML is, for its picture. */
function isUnread(el: Element): boolean {
  if (el.getAttribute("hidden") === null && el.getAttribute("aria-hidden") !== "true")
    if (!isHiddenByStyle(el)) return false;
  return tag(el) !== "math" && !el.querySelector("math");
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

/** Languages a highlighter names by a bare class, beside its own (`hljs`, `sourceCode`). */
const LANGUAGE_NAMES = new Set(
  `bash c c++ clojure cmake cpp cs csharp css dart diff dockerfile elixir elm erlang fortran fsharp
  glsl go graphql groovy haskell hcl html http ini java javascript js json jsonc jsx julia kotlin
  latex lean less lisp lua makefile markdown matlab nginx nim nix objectivec ocaml pascal perl php
  powershell prolog proto protobuf python py r racket rb ruby rust rs sass scala scheme scss sh shell
  sql svelte swift tcl terraform toml ts tsx typescript vb verilog vhdl vim vue wasm xml yaml yml
  zig`.split(/\s+/),
);

/** The language among the classes of a block that Pandoc or highlight.js drew. */
function bareLanguage(cls: string): string | null {
  const names = cls.toLowerCase().split(/\s+/);
  if (!names.includes("hljs") && !names.includes("sourcecode")) return null;
  return names.find((name) => LANGUAGE_NAMES.has(name)) ?? null;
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
    const data =
      el.getAttribute("data-lang") ??
      el.getAttribute("data-language") ??
      el.getAttribute("data-code-block-lang") ??
      // The language of the code only on the code itself: around it, it is that of the page.
      (el === pre ? el.getAttribute("lang") : null);
    const fromData = data ? normaliseLanguage(data) : null;
    if (fromData) return fromData;
    const cls = el.getAttribute("class") ?? "";
    const match =
      /(?:^|\s)(?:(?:language|lang|highlight-source|highlight-text|mw-highlight-lang|highlight)-|brush:\s*)([\w+#.-]+)/.exec(
        cls,
      );
    const fromClass = (match?.[1] ? normaliseLanguage(match[1]) : null) ?? bareLanguage(cls);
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
  "line-number",
  "ln",
  "lnt",
  "hljs-ln-numbers",
  "gutter",
];

function hasClass(el: Element, name: string): boolean {
  return ` ${el.getAttribute("class") ?? ""} `.replace(/\s+/g, " ").includes(` ${name} `);
}

/**
 * Whether an element holds one line of code, shown as a block: Shiki, Sandpack and CodeMirror by
 * its class, others by being a list's item, a division or a span set as a block.
 */
function isCodeLine(el: Element): boolean {
  const name = tag(el);
  if (name === "li" || name === "div" || name === "p" || name === "tr") return true;
  if (/(?:^|[;\s])display\s*:\s*block/i.test(el.getAttribute("style") ?? "")) return true;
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
  // A line break that is all the white space between two elements says nothing of the lines.
  const text = plain.trim().includes("\n") ? plain : rawCodeText(pre, true);
  // Line by line and by hand: a pattern for the spaces at a line's end starts again at each of them.
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) lines[i] = withoutEnd(lines[i] as string);
  if (lines.length > 1 && lines[0] === "") lines.shift();
  while (lines.length && !lines.at(-1)?.trim()) lines.pop();
  const last = lines.length - 1;
  if (last >= 0) lines[last] = (lines[last] as string).trimEnd();
  return lines.join("\n");
}

/** A line without the spaces and tabs at its end. */
function withoutEnd(line: string): string {
  let end = line.length;
  while (end > 0 && (line[end - 1] === " " || line[end - 1] === "\t")) end--;
  return end === line.length ? line : line.slice(0, end);
}

function rawCodeText(pre: Element, blockLines: boolean): string {
  let out = "";
  const twoslash = hasClass(pre, "twoslash");
  /** `line` is where the line an element stands in began, for one line element inside another. */
  const walk = (node: Node, line: number) => {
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
    let start = line;
    if (blockLines && el !== pre && isCodeLine(el)) {
      if (out && line !== out.length) out += "\n";
      start = out.length;
    }
    for (const child of Array.from(el.childNodes)) walk(child, start);
  };
  walk(pre, -1);
  return out;
}

/** Where a link leads: another page (`href`), or a place in the same text (`to`). */
interface Link {
  href?: string;
  to?: string;
}

const NO_LINK: Link = {};

class InlineBuilder {
  parts: Inline[] = [];
  /** Names of places passed since the last words: what comes next is there. */
  places: string[] = [];
  /** Whether the last run ends in a line break. Kept, because asking a growing text each time is slow. */
  private broken = false;

  text(value: string, marks: Mark[], link: Link) {
    if (!value) return;
    // A text node that is only a newline is white space; a line break comes from lineBreak().
    if (value === "\n" && !marks.includes("code")) value = " ";
    const last = this.parts.at(-1);
    if (
      last &&
      "text" in last &&
      // The space before a place is not the place.
      (!this.places.length || !value.trim()) &&
      sameMarks(last.marks ?? [], marks) &&
      last.href === link.href &&
      last.to === link.to &&
      !value.startsWith("\n") &&
      !this.broken
    ) {
      last.text += value;
      this.broken = value.endsWith("\n");
      return;
    }
    const part: Inline = { text: value };
    if (marks.length) part.marks = [...marks];
    Object.assign(part, link);
    if (this.places.length && value.trim()) {
      part.id = this.places.join(" ");
      this.places = [];
    }
    this.broken = value.endsWith("\n");
    this.parts.push(part);
  }

  lineBreak(marks: Mark[], link: Link) {
    const part: Inline = { text: "\n" };
    if (marks.length) part.marks = [...marks];
    Object.assign(part, link);
    this.broken = true;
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

/** An address that begins with `#` is a place in the page, and no address of its own. */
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

/** The longest name of a place that is kept: an `id` is a word or two. */
const MAX_PLACE = 200;

/** The place a `#fragment` names; one with a stray `%` (`#50%-off`) is taken as written. */
export function placeOf(fragment: string): string {
  const raw = fragment.slice(1);
  let name = raw;
  try {
    name = decodeURIComponent(raw);
  } catch {
    // As it is written.
  }
  // A space parts two names while blocks are read, and no `id` holds one.
  return name.length > MAX_PLACE || /\s/.test(name) ? "" : name;
}

/** The fragment of an address that is the page's own, written whole or from its root; else null. */
function ownFragment(value: string, base: string | undefined): string | null {
  if (value.startsWith("#")) return value;
  if (!base || !value.includes("#")) return null;
  try {
    const url = new URL(value, base);
    const page = new URL(base);
    const same = (a: URL) =>
      `${a.hostname.replace(/^www\./, "")}${a.port}${a.pathname.replace(/\/$/, "")}${a.search}`;
    return /^https?:$/.test(url.protocol) && same(url) === same(page) ? url.hash : null;
  } catch {
    return null;
  }
}

/**
 * What carries a place's name, or the place a link leads to, past the generic extractors: of a page's
 * attributes they keep only some, `id` not among them, and this one of MathJax's they do.
 */
const CARRIED = "data-mjx-texclass";

/** What an element carries: `place <name>` for each place it is, and `to <address>` for a link that lost its own. */
function carried(el: Element, what: "place" | "to"): string[] {
  const said = (el.getAttribute(CARRIED) ?? "").split(" ");
  return said.flatMap((word, i) => (i % 2 && said[i - 1] === what ? [word] : []));
}

function carry(el: Element, what: "place" | "to", value: string): void {
  const before = el.getAttribute(CARRIED);
  // A formula has the attribute for itself.
  if (tag(el) === "math") return;
  const said = before && /^(?:place|to) /.test(before) ? `${before} ` : "";
  el.setAttribute(CARRIED, `${said}${what} ${value}`);
}

/** Boxes an extractor takes off a text, and marks it drops for holding no words. */
const LOOSE = new Set(["div", "section", "article", "main", "header", "aside", "span", "a", "dl"]);

/**
 * The element a place is noted on: the first words at or after the one that names it. An empty
 * anchor before a heading is the heading, and a section is its first paragraph.
 */
function standsAt(el: Element): Element {
  let at = el;
  for (let steps = 0; steps < 20 && LOOSE.has(tag(at)); steps++) {
    const words = at.textContent?.trim();
    const first = Array.from(at.childNodes).find((node) => node.textContent?.trim());
    if (words && first?.nodeType === ELEMENT_NODE && BLOCK_TAGS.has(tag(first as Element)))
      at = first as Element;
    else if (words || holdsPicture(at)) return at;
    else {
      // Words beside it are its parent's own.
      let next: Node | null = at.nextSibling;
      while (next && !next.textContent?.trim()) next = next.nextSibling;
      if (next?.nodeType === ELEMENT_NODE) at = next as Element;
      else if (next?.nodeType === TEXT_NODE || !at.parentElement?.nextElementSibling)
        return at.parentElement ?? el;
      else at = at.parentElement.nextElementSibling;
    }
  }
  return at;
}

/**
 * Notes on an element what a generic extractor would take off: the `id` other parts of the page lead
 * to, and the address of the links in `back`, which such an extractor must not see as links
 * (dom.ts). Those lose their `href` here.
 */
export function carryPlaces(document: Document, back: ReadonlySet<Element>): void {
  const wanted = new Set<string>();
  for (const link of Array.from(document.querySelectorAll('a[href*="#"]'))) {
    const href = link.getAttribute("href") ?? "";
    wanted.add(placeOf(href.slice(href.indexOf("#"))));
  }
  for (const el of Array.from(document.querySelectorAll("[id], a[name]"))) {
    const id = [el.getAttribute("id"), el.getAttribute("name")].find((n) => n && wanted.has(n));
    if (id) carry(standsAt(el), "place", id);
  }
  for (const link of back) {
    carry(link, "to", (link.getAttribute("href") ?? "").trim().replace(/\s/g, "%20"));
    link.removeAttribute("href");
  }
}

/** The names other parts of a page know an element by. */
function placesOf(el: Element): string[] {
  const names = [
    ...carried(el, "place"),
    el.getAttribute("id") ?? "",
    tag(el) === "a" ? (el.getAttribute("name") ?? "") : "",
  ];
  return names.filter((name) => name && name.length <= MAX_PLACE && !/\s/.test(name));
}

/** Where an `<a>` leads, or undefined for one that leads nowhere a reader can follow. */
function linkOf(el: Element, base: string | undefined): Link | undefined {
  const value = el.getAttribute("href") ?? carried(el, "to")[0];
  if (!value) return undefined;
  const fragment = ownFragment(value, base);
  if (fragment !== null) {
    const to = placeOf(fragment);
    // Where the text lacks the place, an address written whole still leads to it on the page.
    const href = value.startsWith("#") ? undefined : absoluteUrl(value, base);
    return { ...(href ? { href } : {}), ...(to ? { to } : {}) };
  }
  const href = absoluteUrl(value, base);
  return href ? { href } : undefined;
}

/**
 * Settles which places of a text are led to: a run keeps its `id` only when another run leads there,
 * and one that leads to a place the text does not have is plain text, or a link to it on its page.
 * Runs that were apart for a place nobody leads to are one again.
 */
export function settlePlaces(blocks: Block[], prefix = ""): Block[] {
  const ids = new Map<string, string>();
  const wanted = new Set<string>();
  eachContent(blocks, (content) => {
    for (const part of content) {
      if ("math" in part) continue;
      const names = part.id?.split(" ") ?? [];
      for (const name of names) if (!ids.has(name)) ids.set(name, names[0] as string);
      if (part.to) wanted.add(part.to);
    }
  });
  if (!ids.size && !wanted.size) return blocks;
  const used = new Set([...wanted].flatMap((name) => ids.get(name) ?? []));
  const given = new Set<string>();
  eachContent(blocks, (content) => {
    const settled: Inline[] = [];
    let broken = false;
    for (const part of content) {
      if ("math" in part) {
        settled.push(part);
        continue;
      }
      const { id, to, ...rest } = part;
      const next: Inline = rest;
      const name = id?.split(" ")[0];
      if (name && used.has(name) && !given.has(name)) {
        next.id = prefix + name;
        given.add(name);
      }
      const target = to && ids.get(to);
      if (target) {
        next.to = prefix + target;
        delete next.href;
      }
      const last = settled.at(-1);
      if (
        last &&
        "text" in last &&
        !next.id &&
        last.to === next.to &&
        last.href === next.href &&
        next.text !== "\n" &&
        !broken &&
        sameMarks(last.marks ?? [], next.marks ?? [])
      )
        last.text += next.text;
      else settled.push(next);
      broken = next.text.endsWith("\n");
    }
    content.splice(0, content.length, ...settled);
  });
  return blocks;
}

/** Calls `visit` with every run of inlines in the blocks, in reading order. */
function eachContent(blocks: Block[], visit: (content: Inline[]) => void): void {
  for (const block of blocks) {
    if ("content" in block) visit(block.content);
    else if (block.type === "list") for (const item of block.items) eachContent(item, visit);
    else if (block.type === "quote") eachContent(block.blocks, visit);
    else if (block.type === "table")
      for (const row of block.rows) for (const cell of row.cells) visit(cell.content);
    else if ("caption" in block && block.caption) visit(block.caption);
  }
}

export interface ConvertOptions {
  /** Page URL, used to resolve relative links and image sources. */
  baseUrl?: string | undefined;
  /** What the name of each place begins with, for a text put together from several pages. */
  places?: string;
}

/** Converts the children of `root` to blocks. */
export function htmlToBlocks(root: Element, options: ConvertOptions = {}): Block[] {
  return settlePlaces(convertBlocks(root, options), options.places);
}

/** The same with every place still named, for blocks that are put together before they are settled. */
export function convertBlocks(root: Element, options: ConvertOptions = {}): Block[] {
  return withoutEdgeRules(convert(root, options.baseUrl, new WeakMap()));
}

function convert(
  root: Element,
  baseUrl: string | undefined,
  known: WeakMap<Element, boolean>,
  places: string[] = [],
): Block[] {
  const converter = new Converter(baseUrl, known, places);
  converter.children(root);
  converter.flush();
  return converter.blocks;
}

/** A rule parts two things: one with nothing before it or after it, or beside another, parts none. */
function withoutEdgeRules(blocks: Block[]): Block[] {
  return blocks.filter(
    (block, i) =>
      block.type !== "rule" || (i > 0 && i < blocks.length - 1 && blocks[i + 1]?.type !== "rule"),
  );
}

class Converter {
  blocks: Block[] = [];
  private inline = new InlineBuilder();
  private trailingMedia: Block[] = [];

  constructor(
    private readonly baseUrl: string | undefined,
    private readonly known: WeakMap<Element, boolean>,
    places: string[],
  ) {
    this.inline.places = places;
  }

  /** The blocks of an element inside this one. The places just passed are at its beginning. */
  private inside(el: Element): Block[] {
    return convert(el, this.baseUrl, this.known, this.take(el));
  }

  /** The inlines of an element inside this one. */
  private content(el: Element, flatten = false): Inline[] {
    return inlines(el, this.baseUrl, flatten, this.take(el));
  }

  private take(el: Element): string[] {
    const places = [...this.inline.places, ...placesOf(el)];
    this.inline.places = [];
    return places;
  }

  flush() {
    for (const content of splitOnBlankLines(this.inline.finish()))
      if (hasText(content)) this.blocks.push({ type: "paragraph", content });
    const { places } = this.inline;
    this.inline = new InlineBuilder();
    this.inline.places = places;
    this.blocks.push(...this.trailingMedia);
    this.trailingMedia = [];
  }

  children(el: Element) {
    for (const child of Array.from(el.childNodes)) this.node(child, [], NO_LINK);
  }

  private node(node: Node, marks: Mark[], link: Link) {
    if (node.nodeType === TEXT_NODE) {
      this.inline.text(node.textContent ?? "", marks, link);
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
    if (isTick(el)) {
      this.inline.text(tick(el), marks, link);
      return;
    }
    if (SKIP.has(name)) return;
    if (isUnread(el)) return;

    if (name === "br") {
      this.inline.lineBreak(marks, link);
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
    if (name === "img" || name === "amp-img") {
      const image = this.image(el);
      if (image) this.trailingMedia.push(image);
      return;
    }
    if (name === "picture") {
      const img = el.querySelector("img");
      if (img) this.node(img, marks, link);
      return;
    }

    if (
      !isBlockElement(el) &&
      !(name === "span" || name === "a" || MARKS[name]) &&
      containsBlock(el, this.known)
    ) {
      // Unknown wrapper that holds blocks: treat it as a container.
      this.flush();
      this.inline.places.push(...placesOf(el));
      this.children(el);
      this.flush();
      return;
    }

    if (!isBlockElement(el)) {
      if ((name === "a" || name === "span" || MARKS[name]) && containsBlock(el, this.known)) {
        this.flush();
        this.inline.places.push(...placesOf(el));
        this.children(el);
        this.flush();
        return;
      }
      const mark = MARKS[name];
      const nextMarks = mark && !marks.includes(mark) ? [...marks, mark] : marks;
      const nextLink = name === "a" ? (linkOf(el, this.baseUrl) ?? link) : link;
      this.inline.places.push(...placesOf(el));
      for (const child of Array.from(el.childNodes)) this.node(child, nextMarks, nextLink);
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
        const content = this.content(el);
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
              const nested = this.inside(wrap(li));
              const last = items.at(-1);
              if (last) last.push(...nested);
              else items.push(nested);
            }
            continue;
          }
          const blocks = this.inside(li);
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
        const blocks = withoutEdgeRules(this.inside(el));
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
              this.inline.places.push(...placesOf(el));
              const content = this.content(caption);
              if (hasText(content)) image.caption = content;
            }
            this.blocks.push(image);
          }
          return;
        }
        this.inline.places.push(...placesOf(el));
        this.children(el);
        this.flush();
        return;
      }
      case "table": {
        // A table's caption is its title: kept as a paragraph before it.
        const caption = Array.from(el.children).find((child) => tag(child) === "caption");
        this.inline.places.push(...placesOf(el));
        const title = caption ? this.content(caption) : [];
        if (hasText(title)) this.blocks.push({ type: "paragraph", content: title });
        const table = this.table(el);
        if (table) this.blocks.push(table);
        return;
      }
      case "dt": {
        const content = this.content(el);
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
        this.blocks.push({ type: "rule" });
        return;
      default:
        this.inline.places.push(...placesOf(el));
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
    const content = caption ? this.content(caption) : [];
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
    if (isHiddenByStyle(el)) return null;
    const url = pictureAddress(el, this.baseUrl);
    if (!url || isBadge(url)) return null;
    return {
      type: "image",
      src: url,
      alt: (el.getAttribute("alt") ?? "").trim(),
      ...pictureSize(el),
    };
  }

  private table(el: Element): Block | null {
    const rows: TableRow[] = [];
    for (const tr of Array.from(el.querySelectorAll("tr"))) {
      if (tr.closest("table") !== el) continue;
      const cells = Array.from(tr.children)
        .filter((cell) => tag(cell) === "td" || tag(cell) === "th")
        .map((cell) => ({
          header: tag(cell) === "th",
          content: this.content(cell, true),
          ...span(cell, "colspan"),
          ...span(cell, "rowspan"),
        }));
      if (cells.some((cell) => hasText(cell.content))) rows.push({ cells });
    }
    if (!rows.length) return null;
    // A one-cell layout table is not a table.
    if (rows.every((row) => row.cells.length === 1)) {
      this.blocks.push(...this.inside(el));
      return null;
    }
    return { type: "table", rows };
  }
}

/** Over how many columns or rows a table's cell stands, where that is more than one. */
function span(cell: Element, side: "colspan" | "rowspan"): { colspan?: number; rowspan?: number } {
  const count = Number(cell.getAttribute(side));
  // As many as a browser takes.
  const most = side === "colspan" ? 1000 : 65_534;
  return Number.isInteger(count) && count > 1 ? { [side]: Math.min(count, most) } : {};
}

/** Whether an element is the box of a task in a list. */
function isTick(el: Element): boolean {
  return (
    tag(el) === "input" &&
    el.getAttribute("type")?.toLowerCase() === "checkbox" &&
    el.closest("li") !== null
  );
}

const tick = (el: Element) => (el.hasAttribute("checked") ? "☑ " : "☐ ");

/** Writes the box of every task as a character: generic extractors drop a form's fields. */
export function writeTicks(document: Document): void {
  for (const box of Array.from(document.querySelectorAll('li input[type="checkbox"]')))
    if (isTick(box)) box.replaceWith(document.createTextNode(tick(box)));
}

/** A side of a picture as its page gives it in pixels (`640`, `640px`). */
function side(el: Element, name: "width" | "height"): number | undefined {
  const match = /^\s*(\d{1,5})(?:\.\d+)?(?:px)?\s*$/i.exec(el.getAttribute(name) ?? "");
  const length = Number(match?.[1]);
  return length > 1 ? length : undefined;
}

/** A picture's or a video's size, where the page gives both sides: one alone says no ratio. */
export function pictureSize(el: Element): { width?: number; height?: number } {
  const width = side(el, "width");
  const height = side(el, "height");
  return width && height ? { width, height } : {};
}

/** Whether a picture is too small to be seen, or hidden: it counts its readers. */
export function isPixel(el: Element): boolean {
  const style = el.getAttribute("style") ?? "";
  const tiny = (name: "width" | "height") =>
    /^\s*[01](?:\.0+)?(?:px)?\s*$/i.test(el.getAttribute(name) ?? "") ||
    new RegExp(`(?:^|[;\\s])(?:max-)?${name}\\s*:\\s*[01](?:\\.0+)?(?:px)?\\s*(?:;|!|$)`, "i").test(
      style,
    );
  return tiny("width") || tiny("height") || isHiddenByStyle(el);
}

/** The widest picture that is asked for: about twice the widest column of text. */
const MAX_PICTURE_WIDTH = 2000;

/** Where pages that load a picture late keep its address, and its `srcset`. */
export const LATE = ["data-src", "data-lazy-src", "data-original", "data-orig-src"];
export const LATE_SETS = ["data-srcset", "data-lazy-srcset"];

/**
 * The address of the picture an `<img>` shows: the widest one the page offers up to
 * `MAX_PICTURE_WIDTH`, else the one it names. A `src` beside an address kept for later only holds
 * the place.
 */
export function pictureAddress(el: Element, base: string | undefined): string | undefined {
  const resolve = (value: string | null | undefined) => {
    const url = absoluteUrl(value?.trim() || null, base);
    return url && !/^mailto:/i.test(url) ? url : undefined;
  };
  const first = (names: string[]) =>
    names.map((name) => resolve(el.getAttribute(name))).find(Boolean);
  const sets = (names: string[], of: Element) =>
    names.flatMap((name) => srcset(of.getAttribute(name) ?? ""));
  const widest = (candidates: PictureCandidate[]) => {
    const sized = candidates.flatMap(({ url, size }) => {
      const address = resolve(url);
      return address ? [{ address, size }] : [];
    });
    const fitting = sized.filter(({ size }) => size <= MAX_PICTURE_WIDTH);
    // The largest that fits, or else the smallest there is.
    const best = fitting.length
      ? fitting.reduce((a, b) => (b.size > a.size ? b : a))
      : sized.reduce<(typeof sized)[number] | undefined>(
          (a, b) => (!a || b.size < a.size ? b : a),
          undefined,
        );
    return best?.address;
  };
  const late = first(LATE);
  const own = resolve(el.getAttribute("src"));
  const picture = el.parentElement && tag(el.parentElement) === "picture" ? el.parentElement : null;
  const sources = Array.from(picture?.children ?? []).filter(
    (source) =>
      tag(source) === "source" &&
      // A crop for a narrow screen, and the one for a dark theme.
      !/max-width|prefers-color-scheme\s*:\s*dark/i.test(source.getAttribute("media") ?? ""),
  );
  return (
    widest(sets(LATE_SETS, el)) ??
    (late ? undefined : widest(sets(["srcset"], el))) ??
    late ??
    widest(sources.flatMap((source) => sets([...LATE_SETS, "srcset"], source))) ??
    own
  );
}

function wrap(el: Element): Element {
  const holder = el.ownerDocument.createElement("div");
  holder.appendChild(el.cloneNode(true));
  return holder;
}

/** One picture of a `srcset`; `size` is its width, or for a density (`2x`) a small number. */
interface PictureCandidate {
  url: string;
  size: number;
}

/**
 * The pictures of a `srcset`, in order, as the HTML standard splits it: an address runs to the
 * next whitespace (so a `data:` address keeps its commas), a comma ending it ends its candidate,
 * and a descriptor (`2x`, `640w`) runs to the next comma.
 */
export function srcset(value: string): PictureCandidate[] {
  const found: PictureCandidate[] = [];
  let rest = value;
  for (;;) {
    rest = rest.replace(/^[\s,]+/, "");
    const url = /^\S+/.exec(rest)?.[0];
    if (!url) return found;
    rest = rest.slice(url.length);
    if (url.endsWith(",")) found.push({ url: url.replace(/,+$/, ""), size: 1 });
    else {
      const comma = rest.indexOf(",");
      const descriptor = (comma < 0 ? rest : rest.slice(0, comma)).trim();
      found.push({ url, size: Number(/^([\d.]+)[wx]/.exec(descriptor)?.[1]) || 1 });
      rest = comma < 0 ? "" : rest.slice(comma + 1);
    }
  }
}

/** Inline content of an element, flattening any blocks inside it to text with line breaks. */
export function inlineContent(el: Element, baseUrl?: string, flattenBlocks = false): Inline[] {
  const block: Block = { type: "paragraph", content: inlines(el, baseUrl, flattenBlocks, []) };
  settlePlaces([block]);
  return block.content;
}

function inlines(
  el: Element,
  baseUrl: string | undefined,
  flattenBlocks: boolean,
  places: string[],
): Inline[] {
  const builder = new InlineBuilder();
  builder.places = places;
  const walk = (node: Node, marks: Mark[], link: Link) => {
    if (node.nodeType === TEXT_NODE) {
      builder.text(node.textContent ?? "", marks, link);
      return;
    }
    if (node.nodeType !== ELEMENT_NODE) return;
    const child = node as Element;
    const name = tag(child);
    if (isTick(child)) return builder.text(tick(child), marks, link);
    if (SKIP.has(name)) return;
    // Hidden text is not read: KaTeX's `aria-hidden` rendering repeats the formula as glyphs.
    if (child.hasAttribute("hidden") || child.getAttribute("aria-hidden") === "true") return;
    if (isUnread(child)) return;
    if (name === "br") return builder.lineBreak(marks, link);
    if (name === "math") return builder.math(mathLatex(child));
    if (name === "img") return;
    if (name === "pre") {
      builder.text(codeText(child), [...marks, "code"], link);
      return;
    }
    const mark = MARKS[name];
    const nextMarks = mark && !marks.includes(mark) ? [...marks, mark] : marks;
    const nextLink = name === "a" ? (linkOf(child, baseUrl) ?? link) : link;
    const isBlock = flattenBlocks && isBlockElement(child) && name !== "span";
    if (isBlock) builder.text(" ", marks, link);
    builder.places.push(...placesOf(child));
    for (const grandchild of Array.from(child.childNodes)) walk(grandchild, nextMarks, nextLink);
    if (isBlock) builder.text(" ", marks, link);
  };
  for (const child of Array.from(el.childNodes)) walk(child, [], NO_LINK);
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

/**
 * The address of a picture GitHub serves through its proxy, which every picture of a README is:
 * the proxy's own address ends in it, written in hexadecimal.
 */
function proxied(url: string): string | null {
  const hex = /^https:\/\/camo\.githubusercontent\.com\/[0-9a-f]+\/((?:[0-9a-f]{2})+)$/i.exec(
    url,
  )?.[1];
  if (!hex) return null;
  let bytes = "";
  for (let i = 0; i < hex.length; i += 2)
    bytes += String.fromCharCode(Number.parseInt(hex.slice(i, i + 2), 16));
  return bytes;
}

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
    parsed = new URL(proxied(url) ?? url);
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
