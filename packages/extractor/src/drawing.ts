/**
 * Drawings made in the page (docs/mixed-media.md, step 4; decisions 1059 and 1063): which inline
 * `<svg>` is a figure, and the picture it becomes. The picture's address holds the drawing itself,
 * written anew from a list of what a drawing may hold, so a script, an event attribute or an
 * address outside it has no way in. The reader shows it as an `<img>`, where nothing in it could
 * run or fetch in any case.
 */
import type { Block } from "@library/schema";
import { parseHTML } from "linkedom";

/** The most a drawing may take, in bytes, once it is clean. */
export const MAX_DRAWING_BYTES = 300_000;

/**
 * The most the drawings of one page may take together, as they are stored: an item's content is
 * one row of the database, which holds two megabytes at most.
 */
export const MAX_DRAWINGS_LENGTH = 1_000_000;

/** What every kept drawing's address starts with. */
const DRAWING = "data:image/svg+xml;base64,";

const SVG_NS = "http://www.w3.org/2000/svg";
const HTML_NS = "http://www.w3.org/1999/xhtml";

/** A drawing narrower than this is no figure, unless the page set it in a `<figure>`. */
const MIN_WIDTH = 200;
/** In a `<figure>`, a wordless drawing narrower than this is an icon of the figure's controls. */
const ICON_WIDTH = 64;

/** Where a drawing is a mark on something else: a link, a control, a menu, a formula. */
const MARKS =
  'a, button, nav, summary, label, figcaption, [role="button"], [role="link"], [role="navigation"], [role="menu"], [role="tablist"], mjx-container, .MathJax, .MathJax_SVG, .katex, .mwe-math-element, math, noscript, template, pre';

const SHAPES = "path, rect, circle, ellipse, line, polyline, polygon";

/** Elements a drawing may hold, by their lower-case name: a DOM may have lost the case XML needs. */
const DRAWN = new Map(
  `svg g defs symbol use title desc path rect circle ellipse line polyline polygon text tspan
  textPath marker linearGradient radialGradient stop clipPath mask pattern filter image switch style
  a foreignObject feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix
  feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG
  feFuncR feGaussianBlur feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting
  feSpotLight feTile feTurbulence`
    .split(/\s+/)
    .map((name) => [name.toLowerCase(), name] as const),
);

/** SVG attributes whose case an HTML page may have lost. */
const CASED = new Map(
  `viewBox preserveAspectRatio gradientUnits gradientTransform spreadMethod clipPathUnits
  maskUnits maskContentUnits patternUnits patternContentUnits patternTransform filterUnits
  primitiveUnits markerWidth markerHeight markerUnits refX refY textLength lengthAdjust startOffset
  pathLength stdDeviation baseFrequency numOctaves tableValues kernelMatrix kernelUnitLength
  edgeMode targetX targetY surfaceScale specularConstant specularExponent diffuseConstant
  limitingConeAngle pointsAtX pointsAtY pointsAtZ xChannelSelector yChannelSelector stitchTiles
  preserveAlpha`
    .split(/\s+/)
    .map((name) => [name.toLowerCase(), name] as const),
);

/** What a label written in HTML (`<foreignObject>`) may hold. Of anything else its words stay. */
const LABEL = new Set(
  "div span p br b i em strong u s small sub sup code kbd pre ul ol li table thead tbody tr th td h1 h2 h3 h4 h5 h6 hr".split(
    " ",
  ),
);
const LABEL_ATTRIBUTES = new Set(["class", "style", "colspan", "rowspan", "dir", "align"]);
/** What leaves nothing of itself, its words included. */
const GONE = new Set(
  "script style iframe object embed applet video audio canvas template noscript link meta base input select textarea form frame frameset head".split(
    " ",
  ),
);

/** A picture inside a drawing may only be one the drawing carries itself, and no other SVG. */
const CARRIED = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[\w+/=\s]+$/i;

function name(el: Element): string {
  return el.tagName.toLowerCase();
}

/** A length in pixels, or undefined for one that depends on the page (`100%`, `auto`). */
function pixels(value: string | null | undefined): number | undefined {
  const match = /^\s*([\d.]+)(px|pt|em|rem|ex)?\s*$/i.exec(value ?? "");
  if (!match) return undefined;
  const unit = { pt: 4 / 3, em: 16, rem: 16, ex: 8 }[match[2]?.toLowerCase() ?? ""] ?? 1;
  const length = Number(match[1]) * unit;
  return length > 0 ? length : undefined;
}

function styled(el: Element, property: string): string | undefined {
  const style = el.getAttribute("style") ?? "";
  return new RegExp(`(?:^|;)\\s*${property}\\s*:([^;]*)`, "i").exec(style)?.[1];
}

function viewBox(el: Element): number[] | undefined {
  const box = (el.getAttribute("viewBox") ?? el.getAttribute("viewbox") ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  return box.length === 4 && box.every(Number.isFinite) && (box[2] ?? 0) > 0 && (box[3] ?? 0) > 0
    ? box
    : undefined;
}

/** How wide and how high the page draws it, as far as the drawing says. */
function sizeOf(svg: Element): { width?: number; height?: number } {
  const box = viewBox(svg);
  const ratio = box ? (box[3] as number) / (box[2] as number) : undefined;
  const height = pixels(svg.getAttribute("height")) ?? pixels(styled(svg, "height"));
  const width =
    pixels(svg.getAttribute("width")) ??
    pixels(styled(svg, "width")) ??
    (height && ratio ? height / ratio : undefined) ??
    (box ? Math.min(box[2] as number, pixels(styled(svg, "max-width")) ?? Infinity) : undefined);
  const high = height ?? (width && ratio ? width * ratio : undefined);
  return { ...(width ? { width } : {}), ...(high ? { height: high } : {}) };
}

function isHidden(el: Element): boolean {
  return (
    el.hasAttribute("hidden") ||
    /display:\s*none|visibility:\s*hidden/i.test(el.getAttribute("style") ?? "")
  );
}

/**
 * Whether an `<svg>` is a figure of the page, not an icon, a logo or a decoration: it stands in a
 * `<figure>`, or is at least 200 pixels wide and holds more than one shape or any words.
 */
export function isDrawing(el: Element): boolean {
  if (name(el) !== "svg" || el.parentElement?.closest("svg")) return false;
  if (el.parentElement?.closest(MARKS) || isHidden(el)) return false;
  for (let box = el.parentElement; box; box = box.parentElement) if (isHidden(box)) return false;
  // Far over what is kept: cleaning takes out a part of a drawing, not most of it.
  if (isLarger(el, 4 * MAX_DRAWING_BYTES)) return false;
  const words = Array.from(el.querySelectorAll("text, foreignObject, foreignobject")).some((text) =>
    text.textContent?.trim(),
  );
  const made = new Set(Array.from(el.querySelectorAll("[id]"), (part) => part.getAttribute("id")));
  const shapes =
    el.querySelectorAll(SHAPES).length +
    // A picture from elsewhere is not kept, so a drawing that only frames one is none.
    Array.from(el.querySelectorAll("image")).filter((image) =>
      CARRIED.test((image.getAttribute("href") ?? image.getAttribute("xlink:href") ?? "").trim()),
    ).length +
    // A shape of the page's own sheet of icons is not in the drawing, so it would draw nothing.
    Array.from(el.querySelectorAll("use")).filter((use) => {
      const id = /^#(.+)$/.exec(use.getAttribute("href") ?? use.getAttribute("xlink:href") ?? "");
      return id?.[1] !== undefined && made.has(id[1]);
    }).length;
  const { width } = sizeOf(el);
  if (el.closest("figure")) return words || (shapes > 0 && (width ?? ICON_WIDTH) >= ICON_WIDTH);
  // Outside a figure, what the page hides from a screen reader is decoration, and what stands in
  // the page's own header or footer is its logo.
  if (el.getAttribute("aria-hidden") === "true" || el.closest("header, footer")) return false;
  return (width ?? 0) >= MIN_WIDTH && (words || shapes > 1);
}

/** Whether an element's markup is longer than `most`, without writing it out. */
function isLarger(el: Element, most: number): boolean {
  let length = 0;
  for (const part of [el, ...Array.from(el.querySelectorAll("*"))]) {
    length += 2 * part.tagName.length + 5;
    for (const { name: key, value } of Array.from(part.attributes))
      length += key.length + value.length + 4;
    for (let node = part.firstChild; node; node = node.nextSibling)
      if (node.nodeType === 3) length += node.textContent?.length ?? 0;
    if (length > most) return true;
  }
  return false;
}

/** Takes out every stretch of `text` from `start` to the next `end`, or to where it stops. */
function without(text: string, start: string, end: string): string {
  const lower = text.toLowerCase();
  let out = "";
  let at = 0;
  for (;;) {
    const from = lower.indexOf(start, at);
    if (from < 0) return out + text.slice(at);
    out += text.slice(at, from);
    const to = lower.indexOf(end, from + start.length);
    if (to < 0) return out;
    at = to + end.length;
  }
}

/** What makes a style fetch something, or run something in a browser of long ago. */
const REACHES_OUT =
  /@(?:import|font-face|namespace)|(?:^|[^\w-])(?:-webkit-)?(?:image-set|image|cross-fade|src|expression)\s*\(|url\(\s*(?!["']?#)|javascript:|-moz-binding|behavior\s*:/i;

/** A style without anything that reaches outside the drawing, or "" when that cannot be told. */
function cleanStyle(css: string): string {
  let clean = without(css, "/*", "*/");
  clean = without(clean, "@import", ";");
  clean = without(clean, "@namespace", ";");
  clean = without(clean, "@font-face", "}");
  clean = clean.replace(/url\(\s*(?!["']?#)[^)]{0,4000}\)/gi, "none");
  return REACHES_OUT.test(plainCss(clean)) ? "" : clean.trim();
}

/** A style with its comments out and its escapes undone: either can spell a word another way. */
function plainCss(css: string): string {
  return without(css, "/*", "*/")
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_, code: string) => {
      const point = Number.parseInt(code, 16);
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : "";
    })
    .replace(/\\/g, "");
}

/** Text as XML takes it: no control characters, and no half of a character. */
function escaped(text: string): string {
  return (
    text
      // biome-ignore lint/suspicious/noControlCharactersInRegex: XML refuses exactly these
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
      .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
  );
}

function written(attributes: Map<string, string>): string {
  return Array.from(attributes, ([key, value]) => ` ${key}="${escaped(value)}"`).join("");
}

function attributesOf(el: Element, label: boolean): Map<string, string> {
  const kept = new Map<string, string>();
  for (const { name: raw, value } of Array.from(el.attributes)) {
    const lower = raw.toLowerCase();
    if (lower === "style") {
      const style = cleanStyle(value);
      if (style) kept.set("style", style);
      continue;
    }
    if (label) {
      if (LABEL_ATTRIBUTES.has(lower)) kept.set(lower, value);
      continue;
    }
    if (lower === "href" || lower === "xlink:href") {
      const address = value.trim();
      const within = address.startsWith("#") && name(el) !== "a";
      if (within || (name(el) === "image" && CARRIED.test(address))) kept.set("href", address);
      continue;
    }
    // An event, what only the page's scripts and screen readers read, and any other namespace.
    if (/^(?:on|data-|aria-|xmlns)|^(?:role|tabindex|src|srcdoc)$/.test(lower)) continue;
    if (!/^[a-z_][\w.-]*$/i.test(raw) || REACHES_OUT.test(plainCss(value))) continue;
    kept.set(CASED.get(lower) ?? raw, value);
  }
  return kept;
}

/** What the elements around one say about its paint; `known` where nothing is left to guess. */
interface Paint {
  known: boolean;
  classed: boolean;
  fill: boolean;
  stroke: boolean;
}

const KNOWN: Paint = { known: true, classed: false, fill: true, stroke: true };

const FILLED = new Set(["path", "rect", "circle", "ellipse", "polygon", "polyline"]);

/**
 * The paint of an element, given that of its parent. A shape whose colour only the page's own
 * stylesheet names (it has a class, and no fill of its own or around it) would be solid black
 * without it and cover the words beside it: it is drawn as its outline instead.
 */
function painted(tag: string, attributes: Map<string, string>, around: Paint): Paint {
  const says = (property: string) =>
    attributes.has(property) ||
    new RegExp(`(?:^|;)\\s*${property}\\s*:`, "i").test(attributes.get("style") ?? "");
  const paint = {
    known: around.known || tag === "mask" || tag === "clipPath" || tag === "marker",
    classed: around.classed || attributes.has("class"),
    fill: around.fill || says("fill"),
    stroke: around.stroke || says("stroke"),
  };
  if (!paint.known && paint.classed && !paint.fill && FILLED.has(tag)) {
    attributes.set("fill", "none");
    if (!paint.stroke) attributes.set("stroke", "currentColor");
  }
  return paint;
}

function children(el: Element, label: boolean, paint: Paint): string {
  let out = "";
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === 3 || node.nodeType === 4) out += escaped(node.textContent ?? "");
    else if (node.nodeType === 1)
      out += label ? writeLabel(node as Element) : write(node as Element, paint);
  }
  return out;
}

/** An element of the drawing, or nothing for one a drawing may not hold. */
function write(el: Element, around: Paint): string {
  const tag = DRAWN.get(name(el));
  if (!tag) return "";
  if (tag === "style") {
    const style = cleanStyle(el.textContent ?? "");
    return style ? `<style>${escaped(style)}</style>` : "";
  }
  // A link inside the drawing leads nowhere from a picture: what it holds stays.
  const as = tag === "a" ? "g" : tag;
  const attributes = attributesOf(el, false);
  const paint = painted(tag, attributes, around);
  const inside = children(el, tag === "foreignObject", paint);
  const open = `<${as}${written(attributes)}`;
  return inside ? `${open}>${inside}</${as}>` : `${open}/>`;
}

/** An element of a label written in HTML. */
function writeLabel(el: Element): string {
  const tag = name(el);
  if (tag === "svg") return write(el, KNOWN).replace("<svg", `<svg xmlns="${SVG_NS}"`);
  if (GONE.has(tag)) return "";
  const inside = children(el, true, KNOWN);
  if (!LABEL.has(tag)) return inside;
  const outer = el.parentElement && LABEL.has(name(el.parentElement)) ? "" : ` xmlns="${HTML_NS}"`;
  const open = `<${tag}${outer}${written(attributesOf(el, true))}`;
  return inside ? `${open}>${inside}</${tag}>` : `${open}/>`;
}

/** Properties of the drawing's own box, which only meant something in the page around it. */
const BOX =
  /(?:^|;)\s*(?:(?:min-|max-)?(?:width|height|inline-size|block-size)|margin(?:-\w+)?|padding(?:-\w+)?|position|top|left|right|bottom|inset|float|display|overflow|contain|cursor|aspect-ratio)\s*:[^;]*/gi;

/** The drawing as a document of its own, or null when it is too large to keep. */
export function cleanDrawing(svg: Element): string | null {
  const attributes = attributesOf(svg, false);
  const { width, height } = sizeOf(svg);
  for (const [side, length] of [
    ["width", width],
    ["height", height],
  ] as const) {
    if (length) attributes.set(side, String(Math.round(length * 100) / 100));
    else attributes.delete(side);
  }
  if (!viewBox(svg)) {
    attributes.delete("viewBox");
    if (width && height) attributes.set("viewBox", `0 0 ${width} ${height}`);
  }
  const style = attributes
    .get("style")
    ?.replace(BOX, "")
    .replace(/^[;\s]+/, "");
  if (style) attributes.set("style", style);
  else attributes.delete("style");
  // With a style of its own the drawing says itself how it is painted.
  const known = Array.from(svg.querySelectorAll("style")).some((own) => own.textContent?.trim());
  const paint = painted("svg", attributes, {
    known,
    classed: false,
    fill: false,
    stroke: false,
  });
  const drawing = `<svg xmlns="${SVG_NS}"${written(attributes)}>${children(svg, false, paint)}</svg>`;
  return new TextEncoder().encode(drawing).length > MAX_DRAWING_BYTES ? null : drawing;
}

/** What the page calls the drawing: its label, else its `<title>`. */
export function drawingName(svg: Element): string {
  const labelled = (svg.getAttribute("aria-labelledby") ?? "")
    .split(/\s+/)
    .map((id) => (id ? (svg.ownerDocument.getElementById(id)?.textContent ?? "") : ""))
    .join(" ");
  const title = Array.from(svg.children).find((child) => name(child) === "title")?.textContent;
  return (svg.getAttribute("aria-label")?.trim() || labelled.trim() || title || "")
    .replace(/\s+/g, " ")
    .trim();
}

/** A clean drawing as a picture's address. */
function address(drawing: string): string {
  let bytes = "";
  for (const byte of new TextEncoder().encode(drawing)) bytes += String.fromCharCode(byte);
  return DRAWING + btoa(bytes);
}

/** The picture an `<svg>` becomes, or null for one that is too large or cannot be read. */
export function drawingBlock(svg: Element): Block | null {
  try {
    const drawing = cleanDrawing(svg);
    return drawing === null
      ? null
      : { type: "image", src: address(drawing), alt: drawingName(svg) };
  } catch {
    // Nested deeper than can be walked.
    return null;
  }
}

/** The first element of a kind in markup of its own. */
export function parseMarkup(markup: string, selector: string): Element | null {
  const { document } = parseHTML(`<!DOCTYPE html><html><body>${markup}</body></html>`);
  return document.querySelector(selector) as unknown as Element | null;
}

/** The picture of a drawing given as markup, which is read and cleaned like the page's own. */
export function markupDrawing(markup: string, alt: string): Block | null {
  const svg = parseMarkup(markup, "svg");
  const block = svg && drawingBlock(svg);
  return block?.type === "image" ? { ...block, alt } : null;
}

/** Whether a block's picture is a drawing kept from the page. */
export function isDrawingBlock(block: Block): boolean {
  return block.type === "image" && block.src.startsWith("data:image/svg+xml");
}

/**
 * The blocks with no more drawings than an item has room for: the first ones, in reading order.
 * One that is left out leaves its caption.
 */
export function withRoomForDrawings(blocks: Block[], length = MAX_DRAWINGS_LENGTH): Block[] {
  let room = length;
  const visit = (list: Block[]): Block[] =>
    list.flatMap((block): Block[] => {
      if (block.type === "list") return [{ ...block, items: block.items.map(visit) }];
      if (block.type === "quote") return [{ ...block, blocks: visit(block.blocks) }];
      if (block.type !== "image" || !isDrawingBlock(block)) return [block];
      if (block.src.length <= room) {
        room -= block.src.length;
        return [block];
      }
      return block.caption ? [{ type: "paragraph", content: block.caption }] : [];
    });
  return visit(blocks);
}
