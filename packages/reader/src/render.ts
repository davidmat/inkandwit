/**
 * Renders canonical content blocks to DOM for reading.
 *
 * Every element that holds content text is a "leaf" with `data-o`: its start in the text model
 * (text.ts). A leaf's text nodes, in order, are its slice of the text model, except "atoms":
 * elements with `data-l` (rendered math, line breaks) that stand for that many characters of the
 * model and whose inside is not model text. Separators between blocks are in the model only.
 */
import type { AudioBlock, Block, Inline, Mark, VideoBlock } from "@library/schema";
import hljs from "highlight.js/lib/common";
import katex from "katex";
import { audioPlayer, embedCard, safeMediaSrc, videoPlayer } from "./players";
import { blockText, contentText, inlinesText } from "./text";

const MARK_TAGS: Record<Mark, string> = {
  bold: "strong",
  italic: "em",
  code: "code",
  strike: "s",
  sub: "sub",
  sup: "sup",
};

/** A letter of a script with a direction, and one of a script written from right to left. */
const STRONG = /\p{L}/u;
const RIGHT_TO_LEFT =
  /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;

/** Languages the highlighter knows, by any of their names. */
export function knownLanguage(language: string | null): string | null {
  if (!language) return null;
  return hljs.getLanguage(language) ? language : null;
}

/** Highlighted HTML for code whose text content is exactly `text`. */
export function highlightCode(text: string, language: string | null): string | null {
  const known = knownLanguage(language);
  if (!known) return null;
  return hljs.highlight(text, { language: known, ignoreIllegals: true }).value;
}

export interface RenderOptions {
  /** Copies a code block's text. Defaults to the async clipboard API. */
  copy?: (text: string) => Promise<void>;
  /**
   * Where a picture of another site is loaded from, when that is not its own address: the iPhone
   * app keeps them. One that does not come from there is asked for at its own address.
   */
  pictureFrom?: (src: string) => string;
}

class Renderer {
  pos = 0;
  constructor(
    readonly doc: Document,
    readonly options: RenderOptions,
  ) {}

  el<K extends keyof HTMLElementTagNameMap>(name: K, className?: string): HTMLElementTagNameMap[K] {
    const element = this.doc.createElement(name);
    if (className) element.className = className;
    return element;
  }

  leaf(element: HTMLElement, length: number): HTMLElement {
    element.dataset.o = String(this.pos);
    this.pos += length;
    return element;
  }

  blocks(blocks: Block[], parent: Node): void {
    blocks.forEach((block, i) => {
      if (i > 0) this.pos += 1; // "\n"
      parent.appendChild(this.block(block));
    });
  }

  block(block: Block): Node {
    switch (block.type) {
      case "paragraph": {
        const p = this.el("p");
        p.dir = "auto";
        if (block.time) {
          // A transcript passage: its time is shown in the margin (by CSS, so it is not
          // selectable text) and a click on the passage plays from there (reader.ts).
          p.classList.add("reader-timed");
          p.dataset.start = String(block.time.start);
          p.dataset.end = String(block.time.end);
          p.dataset.time = formatTime(block.time.start);
        }
        this.inlines(block.content, p);
        return p;
      }
      case "heading": {
        const h = this.el(`h${block.level}` as "h1");
        h.dir = "auto";
        this.inlines(block.content, h);
        return h;
      }
      case "code":
        return this.code(block.text, block.language);
      case "math": {
        const div = this.el("div", "reader-math-block");
        this.math(div, block.latex, true);
        return this.leaf(div, block.latex.length);
      }
      case "image": {
        const figure = this.el("figure", "reader-image");
        // A drawing kept from the page (decision 1059): shown on paper, whatever the theme.
        if (/^data:image\/svg\+xml/i.test(block.src)) figure.classList.add("reader-drawing");
        const img = this.el("img");
        const src = safeImageSrc(block.src);
        const { pictureFrom } = this.options;
        if (src && pictureFrom && /^https?:/i.test(src)) {
          img.dataset.source = src;
          img.addEventListener(
            "error",
            () => {
              img.src = src;
            },
            { once: true },
          );
          img.src = pictureFrom(src);
        } else if (src) img.src = src;
        // A picture its page says nothing about is heard by its description (decision 1065).
        img.alt = block.alt.trim() ? block.alt : (block.description ?? "");
        img.loading = "lazy";
        figure.appendChild(img);
        this.caption(block.caption, figure);
        return figure;
      }
      case "video": {
        const figure = this.el("figure", "reader-video");
        if (block.start) figure.dataset.from = String(block.start);
        this.names(figure, block);
        const name = inlinesText(block.caption ?? []).trim();
        figure.append(videoPlayer(this.doc, block, safeImageSrc(block.poster), name));
        this.caption(block.caption, figure);
        this.transcript(block, figure);
        return figure;
      }
      case "audio": {
        const figure = this.el("figure", "reader-audio");
        this.names(figure, block);
        const name = inlinesText(block.caption ?? []).trim();
        figure.append(...audioPlayer(this.doc, block, name));
        this.caption(block.caption, figure);
        this.transcript(block, figure);
        return figure;
      }
      case "rule":
        return this.el("hr", "reader-rule");
      case "embed":
        return embedCard(this.doc, block);
      case "list": {
        const list = this.el(block.ordered ? "ol" : "ul");
        this.direction(list, block);
        if (block.ordered && block.start !== undefined && block.start !== 1)
          (list as HTMLOListElement).start = block.start;
        block.items.forEach((item, i) => {
          if (i > 0) this.pos += 1;
          const li = this.el("li");
          this.blocks(item, li);
          list.appendChild(li);
        });
        return list;
      }
      case "quote": {
        const quote = this.el("blockquote");
        this.direction(quote, block);
        this.blocks(block.blocks, quote);
        return quote;
      }
      case "table": {
        const wrapper = this.el("div", "reader-table");
        wrapper.style.overflowX = "auto";
        const table = this.el("table");
        const body = this.el("tbody");
        block.rows.forEach((row, r) => {
          if (r > 0) this.pos += 1;
          const tr = this.el("tr");
          row.cells.forEach((cell, c) => {
            if (c > 0) this.pos += 1; // "\t"
            const td = this.el(cell.header ? "th" : "td");
            td.dir = "auto";
            if (cell.colspan) td.colSpan = cell.colspan;
            if (cell.rowspan) td.rowSpan = cell.rowspan;
            this.inlines(cell.content, td);
            tr.appendChild(td);
          });
          body.appendChild(tr);
        });
        table.appendChild(body);
        wrapper.appendChild(table);
        return wrapper;
      }
      default:
        // A kind of block this version does not know (an app older than the content it was sent)
        // draws nothing, and adds nothing to the text model either.
        return this.doc.createDocumentFragment();
    }
  }

  /**
   * The direction of a list or a quotation, which draws its markers or its bar on the side its
   * text begins. `auto` does not look into an element that has a `dir` of its own, as every block
   * in it has, so the first strong letter is looked for here.
   */
  direction(element: HTMLElement, block: Block): void {
    const strong = STRONG.exec(blockText(block))?.[0];
    if (strong) element.dir = RIGHT_TO_LEFT.test(strong) ? "rtl" : "ltr";
  }

  caption(content: Inline[] | undefined, figure: HTMLElement): void {
    if (!content) return;
    const caption = this.el("figcaption");
    caption.dir = "auto";
    this.inlines(content, caption);
    figure.appendChild(caption);
  }

  /** Names a figure's media, so its state and its transcript's passages find the player. */
  names(figure: HTMLElement, block: VideoBlock | AudioBlock): void {
    const src = safeMediaSrc(block.src);
    if (src) figure.dataset.media = src;
    if (block.duration) figure.dataset.duration = String(block.duration);
  }

  /**
   * What is said in a player, folded under it. In the text model a separator stands between the
   * caption and the transcript only where there is a caption (`blockText`).
   */
  transcript(block: VideoBlock | AudioBlock, figure: HTMLElement): void {
    if (!block.transcript || !contentText(block.transcript)) return;
    if (block.caption && inlinesText(block.caption)) this.pos += 1;
    const details = this.el("details", "reader-transcript");
    const summary = this.el("summary");
    summary.textContent = "Transcript";
    const body = this.el("div");
    this.blocks(block.transcript, body);
    details.append(summary, body);
    figure.appendChild(details);
  }

  code(text: string, language: string | null): HTMLElement {
    const figure = this.el("figure", "reader-code");
    figure.dir = "ltr";
    const bar = this.el("div", "reader-code-bar");
    bar.setAttribute("contenteditable", "false");
    bar.style.userSelect = "none";
    const label = this.el("span", "reader-code-language");
    label.textContent = language ?? "";
    const button = this.el("button", "reader-copy");
    button.type = "button";
    button.textContent = "Copy";
    button.setAttribute("aria-label", language ? `Copy ${language} code` : "Copy code");
    const copy =
      this.options.copy ??
      ((value: string) =>
        this.doc.defaultView?.navigator.clipboard.writeText(value) as Promise<void>);
    button.addEventListener("click", async () => {
      try {
        await copy(text);
        button.textContent = "Copied";
      } catch {
        button.textContent = "Copy failed";
      }
      setTimeout(() => {
        button.textContent = "Copy";
      }, 1500);
    });
    bar.append(label, button);

    const pre = this.el("pre");
    // Inline so the guarantees hold wherever the reader is embedded, whatever the host's styles.
    pre.style.overflowX = "auto";
    pre.style.whiteSpace = "pre";
    pre.tabIndex = 0; // scrollable with the keyboard
    const code = this.el("code", "hljs");
    if (language) {
      code.dataset.language = language;
      // A label such as "shell script" is kept, but only a single word can be a class name.
      if (/^[\w+#.-]+$/.test(language)) code.classList.add(`language-${language}`);
    }
    const html = highlightCode(text, language);
    if (html === null) code.textContent = text;
    else code.innerHTML = html;
    pre.appendChild(this.leaf(code, text.length));
    figure.append(bar, pre);
    // Its diagram is drawn once the text is on the page (diagrams.ts).
    if (language === "mermaid") figure.dataset.diagram = "source";
    return figure;
  }

  math(element: HTMLElement, latex: string, displayMode: boolean): void {
    element.dataset.l = String(latex.length);
    element.title = latex;
    element.dir = "ltr";
    try {
      // `maxSize` caps what `\rule` and sizing commands may draw, in em (#252).
      katex.render(latex, element, {
        displayMode,
        throwOnError: false,
        output: "htmlAndMathml",
        maxSize: 20,
        maxExpand: 500,
      });
    } catch {
      element.textContent = latex;
    }
  }

  inlines(content: Inline[], parent: HTMLElement): void {
    for (const part of content) parent.appendChild(this.inline(part));
  }

  inline(part: Inline): HTMLElement {
    if ("math" in part) {
      const span = this.el("span", "reader-math");
      this.math(span, part.math, false);
      return this.leaf(span, part.math.length);
    }
    let outer: HTMLElement;
    const href = safeHref(part.href);
    if (href) {
      const a = this.el("a");
      a.href = href;
      a.rel = "noopener noreferrer";
      outer = a;
    } else outer = this.el("span");
    let inner = outer;
    for (const mark of part.marks ?? []) {
      const element = this.el(MARK_TAGS[mark] as "span");
      inner.appendChild(element);
      inner = element;
    }
    // A line break inside text is "\n" in the model and <br> on screen.
    part.text.split("\n").forEach((line, i) => {
      if (i > 0) {
        const br = this.el("br");
        br.dataset.l = "1";
        inner.appendChild(br);
      }
      if (line) inner.appendChild(this.doc.createTextNode(line));
    });
    return this.leaf(outer, part.text.length);
  }
}

/** A time in seconds as m:ss, or h:mm:ss from an hour. */
export function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** Renders blocks into a fragment of `doc`. Returns it with the length of its text model. */
export function renderBlocks(
  doc: Document,
  blocks: Block[],
  options: RenderOptions = {},
): { fragment: DocumentFragment; length: number } {
  const renderer = new Renderer(doc, options);
  const fragment = doc.createDocumentFragment();
  renderer.blocks(blocks, fragment);
  return { fragment, length: renderer.pos };
}

/** Link schemes a saved page may use; anything else (javascript:, data:, vbscript:) is not a link. */
const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/**
 * A picture's address as the reader may load it: a web address, an inline picture, or a path on
 * the API (an EPUB's own pictures, `/items/<id>/assets/<name>`). Anything else is left out (#250).
 */
export function safeImageSrc(src: string | undefined | null): string | undefined {
  if (!src) return undefined;
  // A path stays on this host only if resolving it keeps the origin: browsers read `\` as `/` and
  // drop tabs and newlines, so `/\evil.example/x.png` would otherwise load from another host.
  if (src.startsWith("/"))
    try {
      return new URL(src, "https://reader.invalid").origin === "https://reader.invalid"
        ? src
        : undefined;
    } catch {
      return undefined;
    }
  if (/^data:image\//i.test(src)) return src;
  try {
    const { protocol } = new URL(src);
    return protocol === "http:" || protocol === "https:" ? src : undefined;
  } catch {
    return undefined;
  }
}

/** The link as given if it is absolute with a safe scheme, otherwise undefined. */
export function safeHref(href: string | undefined | null): string | undefined {
  if (!href) return undefined;
  try {
    return SAFE_PROTOCOLS.has(new URL(href).protocol) ? href : undefined;
  } catch {
    return undefined;
  }
}
