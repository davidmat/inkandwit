/**
 * Maps between DOM positions in rendered content and positions in its text model, and paints
 * highlights. See render.ts for the leaf and atom conventions.
 */
import { type Position, snapToCharacter } from "./text";

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;

export const HIGHLIGHT_CLASS = "reader-highlight";
/**
 * A mark over nothing to read: in a code block, the break between two lines with the indentation
 * of the next. It belongs to its highlight like the others (a click there opens it, and the marks
 * together hold the quote), but it is not painted, so a highlight over several lines of code marks
 * the code and not the room before it.
 */
export const GAP_CLASS = "reader-highlight-gap";

function isElement(node: Node): node is HTMLElement {
  return node.nodeType === ELEMENT_NODE;
}

function isAtom(node: Node): boolean {
  return isElement(node) && node.dataset.l !== undefined;
}

/** Model characters a node stands for. */
function nodeLength(node: Node): number {
  if (node.nodeType === TEXT_NODE) return (node as Text).data.length;
  if (!isElement(node)) return 0;
  if (isAtom(node)) return Number(node.dataset.l);
  let n = 0;
  for (const child of Array.from(node.childNodes)) n += nodeLength(child);
  return n;
}

/** Leaves of rendered content, in document order. */
export function leaves(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>("[data-o]"));
}

function leafStart(leaf: HTMLElement): number {
  return Number(leaf.dataset.o);
}

export function leafLength(leaf: HTMLElement): number {
  return nodeLength(leaf);
}

function closestLeaf(node: Node, root: HTMLElement): HTMLElement | null {
  for (let n: Node | null = node; n && n !== root; n = n.parentNode)
    if (isElement(n) && n.dataset.o !== undefined) return n;
  return null;
}

/** Model characters inside `leaf` before the DOM point (container, offset). */
function lengthBefore(leaf: HTMLElement, container: Node, offset: number): number {
  let count = 0;
  const walk = (node: Node): boolean => {
    if (node === container) {
      if (node.nodeType === TEXT_NODE) count += offset;
      else
        for (const child of Array.from(node.childNodes).slice(0, offset))
          count += nodeLength(child);
      return true;
    }
    if (node !== leaf && (node.nodeType === TEXT_NODE || isAtom(node))) {
      count += nodeLength(node);
      return false;
    }
    for (const child of Array.from(node.childNodes)) if (walk(child)) return true;
    return false;
  };
  walk(leaf);
  return count;
}

/** Model characters inside `leaf` before `node` starts. */
function lengthBeforeNode(leaf: HTMLElement, node: Node): number {
  const parent = node.parentNode as Node;
  return lengthBefore(leaf, parent, Array.from(parent.childNodes).indexOf(node as ChildNode));
}

/**
 * The text-model offset of a DOM point. `bias` says which way to go when the point is not inside
 * content text (between blocks, on a copy button) or inside an atom: a selection's start moves
 * forward to the next text, its end back to the previous.
 */
export function pointToOffset(
  root: HTMLElement,
  container: Node,
  offset: number,
  bias: "start" | "end",
): number {
  const leaf = closestLeaf(container, root);
  if (leaf) {
    let atom: HTMLElement | null = null;
    for (let n: Node | null = container; n && n !== leaf.parentNode; n = n.parentNode)
      if (isAtom(n)) atom = n as HTMLElement;
    if (atom) {
      const before = atom === leaf ? 0 : lengthBeforeNode(leaf, atom);
      return leafStart(leaf) + (bias === "start" ? before : before + nodeLength(atom));
    }
    return leafStart(leaf) + lengthBefore(leaf, container, offset);
  }
  const point = root.ownerDocument.createRange();
  point.setStart(container, offset);
  point.collapse(true);
  const all = leaves(root);
  if (bias === "start") {
    for (const l of all) if (point.comparePoint(l, 0) >= 0) return leafStart(l);
    const last = all.at(-1);
    return last ? leafStart(last) + leafLength(last) : 0;
  }
  for (let i = all.length - 1; i >= 0; i--) {
    const l = all[i] as HTMLElement;
    if (point.comparePoint(l, l.childNodes.length) <= 0) return leafStart(l) + leafLength(l);
  }
  return 0;
}

/** The text-model span of a DOM range, clipped to the content. Null when it covers no text. */
export function rangeToPosition(root: HTMLElement, range: Range): Position | null {
  const bounds = root.ownerDocument.createRange();
  bounds.selectNodeContents(root);
  if (
    range.compareBoundaryPoints(Range.END_TO_START, bounds) > 0 ||
    range.compareBoundaryPoints(Range.START_TO_END, bounds) < 0
  )
    return null; // entirely outside
  const startsInside = range.compareBoundaryPoints(Range.START_TO_START, bounds) >= 0;
  const endsInside = range.compareBoundaryPoints(Range.END_TO_END, bounds) <= 0;
  const start = startsInside
    ? pointToOffset(root, range.startContainer, range.startOffset, "start")
    : pointToOffset(root, root, 0, "start");
  const end = endsInside
    ? pointToOffset(root, range.endContainer, range.endOffset, "end")
    : pointToOffset(root, root, root.childNodes.length, "end");
  return end > start ? { start, end } : null;
}

type Piece = { node: Node; start: number; end: number; atom: boolean };

function pieces(leaf: HTMLElement): Piece[] {
  const out: Piece[] = [];
  let pos = leafStart(leaf);
  const walk = (node: Node) => {
    if (node.nodeType === TEXT_NODE || isAtom(node)) {
      const length = nodeLength(node);
      out.push({ node, start: pos, end: pos + length, atom: node.nodeType !== TEXT_NODE });
      pos += length;
      return;
    }
    for (const child of Array.from(node.childNodes)) walk(child);
  };
  if (isAtom(leaf)) walk(leaf);
  else for (const child of Array.from(leaf.childNodes)) walk(child);
  return out;
}

function inCode(node: Node): HTMLElement | null {
  for (let n: Node | null = node.parentNode; n; n = n.parentNode)
    if (isElement(n) && n.tagName === "PRE") return n;
  return null;
}

/** Whether the text of a code block before `node` ends at the start of a line. */
function startsLine(pre: HTMLElement, node: Text): boolean {
  const before = pre.ownerDocument.createRange();
  before.setStart(pre, 0);
  before.setEnd(node, 0);
  return /(^|\n)[ \t]*$/.test(before.toString());
}

/**
 * Lengths of the runs of a highlighted text in a code block, text and gap by turns, the first one
 * text (and empty when the text begins with a gap). A gap is a line break with the spaces and tabs
 * around it, and the indentation of a line whose break came before this text.
 */
function codeRuns(data: string, atLineStart: boolean): number[] {
  const gaps: [number, number][] = [];
  const lead = atLineStart ? (/^[ \t]+/.exec(data)?.[0].length ?? 0) : 0;
  if (lead) gaps.push([0, lead]);
  const gap = /[ \t]*\n[ \t]*/g;
  for (let found = gap.exec(data); found; found = gap.exec(data)) {
    const end = found.index + found[0].length;
    const last = gaps.at(-1);
    // The indentation that led the text can run on into a break: one gap.
    if (last && found.index <= last[1]) last[1] = Math.max(last[1], end);
    else gaps.push([found.index, end]);
  }
  const runs: number[] = [];
  let at = 0;
  for (const [start, end] of gaps) {
    runs.push(start - at, end - start);
    at = end;
  }
  if (at < data.length) runs.push(data.length - at);
  return runs;
}

/** Wraps the content in a text-model span in `<mark>` elements carrying the highlight's ID. */
export function paint(
  root: HTMLElement,
  id: string,
  position: Position,
  classes: string[] = [],
): HTMLElement[] {
  const doc = root.ownerDocument;
  const marks: HTMLElement[] = [];
  const wrap = (node: Node, gap = false) => {
    const mark = doc.createElement("mark");
    mark.className = [HIGHLIGHT_CLASS, ...classes, ...(gap ? [GAP_CLASS] : [])].join(" ");
    mark.dataset.highlight = id;
    node.parentNode?.insertBefore(mark, node);
    mark.appendChild(node);
    marks.push(mark);
  };
  const todo: Piece[] = [];
  const all = leaves(root);
  for (let i = Math.max(0, lastStarting(all, position.start)); i < all.length; i++) {
    const leaf = all[i] as HTMLElement;
    if (leafStart(leaf) >= position.end) break;
    for (const piece of pieces(leaf))
      if (piece.end > position.start && piece.start < position.end && piece.end > piece.start)
        todo.push(piece);
  }
  // The code block being painted, and whether the text painted so far ends at a line's start.
  let block: HTMLElement | null = null;
  let atLineStart = false;
  for (const piece of todo) {
    if (piece.atom) {
      wrap(piece.node);
      block = null;
      continue;
    }
    let text = piece.node as Text;
    // A split inside a surrogate pair would break the character in two glyphs.
    const from = snapToCharacter(
      text.data,
      Math.max(position.start, piece.start) - piece.start,
      -1,
    );
    const to = snapToCharacter(text.data, Math.min(position.end, piece.end) - piece.start, 1);
    if (from > 0) text = text.splitText(from);
    if (to - from < text.data.length) text.splitText(to - from);
    const pre = inCode(text);
    if (!pre) {
      wrap(text);
      block = null;
      continue;
    }
    if (block !== pre) atLineStart = startsLine(pre, text);
    block = pre;
    const data = text.data;
    const runs = codeRuns(data, atLineStart);
    atLineStart = /\n[ \t]*$/.test(data) || (atLineStart && /^[ \t]*$/.test(data));
    for (const [i, length] of runs.entries()) {
      if (!length) continue;
      const rest = length < text.data.length ? text.splitText(length) : null;
      wrap(text, i % 2 === 1);
      if (!rest) break;
      text = rest;
    }
  }
  return marks;
}

/** Takes marks away, leaving the content as it was. */
export function unwrap(marks: HTMLElement[]): void {
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
    parent.normalize();
  }
}

/** Removes a highlight's marks, by its id. */
export function unpaint(root: HTMLElement, id: string): void {
  unwrap(
    Array.from(root.querySelectorAll<HTMLElement>("mark[data-highlight]")).filter(
      (mark) => mark.dataset.highlight === id,
    ),
  );
}

/** The last of these leaves that starts at or before an offset; -1 when none does. */
function lastStarting(all: HTMLElement[], offset: number): number {
  let low = 0;
  let high = all.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (leafStart(all[middle] as HTMLElement) <= offset) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/** The leaf holding a text-model offset (the last one starting at or before it). */
export function leafAt(root: HTMLElement, offset: number): HTMLElement | null {
  const all = leaves(root);
  return all[lastStarting(all, offset)] ?? null;
}

/** The DOM point of a text-model offset: where a selection that begins or ends there stands. */
function pointAt(root: HTMLElement, offset: number, bias: "start" | "end"): [Node, number] | null {
  // An end that is also the start of the next text belongs to the text before it.
  const leaf = leafAt(root, bias === "end" ? offset - 1 : offset);
  if (!leaf) return null;
  for (const { node, start, end, atom } of pieces(leaf)) {
    if (bias === "start" ? offset >= end : offset > end) continue;
    if (!atom) return [node, Math.max(0, offset - start)];
    const parent = node.parentNode as Node;
    const at = Array.from(parent.childNodes).indexOf(node as ChildNode);
    return [parent, bias === "start" ? at : at + 1];
  }
  return [leaf, leaf.childNodes.length];
}

/**
 * Changes the marks in the text and keeps what is selected: taking a mark away moves the words in
 * it, and a selection that starts there would lose them (#899).
 */
export function keepSelection(root: HTMLElement, change: () => void): void {
  const selection = root.ownerDocument.getSelection();
  const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
  const inside = range && root.contains(range.startContainer) && root.contains(range.endContainer);
  const before = inside ? rangeToPosition(root, range) : null;
  if (!selection || !range || !before) {
    change();
    return;
  }
  const isBackward =
    selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
  change();
  const now = selection.rangeCount ? rangeToPosition(root, selection.getRangeAt(0)) : null;
  if (now?.start === before.start && now.end === before.end) return;
  const start = pointAt(root, before.start, "start");
  const end = pointAt(root, before.end, "end");
  if (!start || !end) return;
  const [anchor, focus] = isBackward ? [end, start] : [start, end];
  selection.setBaseAndExtent(...anchor, ...focus);
}

/** Whether an element is in a transcript that is folded away. */
function folded(element: HTMLElement): boolean {
  return element.closest("details:not([open])") !== null;
}

/**
 * Shows a diagram's source in the place of its drawing, or the drawing again. `data-diagram` says
 * which: a source that was asked for before its diagram was drawn stays shown.
 */
export function showSource(figure: HTMLElement, shown: boolean): void {
  figure.dataset.diagram = shown ? "asked" : "drawn";
  const pre = figure.querySelector("pre");
  const drawing = figure.querySelector<HTMLElement>(".reader-diagram");
  if (!pre || !drawing) return;
  pre.hidden = !shown;
  drawing.hidden = shown;
  figure.querySelector(".reader-source")?.setAttribute("aria-pressed", String(shown));
}

/** A heading of a text, or a page of a PDF: a place its contents go to. */
export interface Heading {
  level: number;
  text: string;
  element: HTMLElement;
}

/**
 * The headings of rendered content, in order. One that is hidden (the title said again above its
 * own text) or folded away in a transcript is no place to go to.
 */
export function headingsOf(root: HTMLElement): Heading[] {
  return Array.from(root.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")).flatMap(
    (element) => {
      const text = (element.textContent ?? "").replace(/\s+/g, " ").trim();
      if (!text || element.closest("[hidden]") || folded(element)) return [];
      return [{ level: Number(element.tagName.slice(1)), text, element }];
    },
  );
}

/** What stands on the page for a leaf: itself, or the diagram drawn from it. */
function standing(leaf: HTMLElement): HTMLElement {
  return leaf.closest<HTMLElement>('figure[data-diagram="drawn"]') ?? leaf;
}

/** Brings an element out of what hides it: a folded transcript, or a diagram drawn from it. */
export function unfold(element: HTMLElement): void {
  const diagram = element.closest<HTMLElement>("figure[data-diagram]");
  if (diagram) showSource(diagram, true);
  const details = element.closest<HTMLDetailsElement>("details:not([open])");
  if (details) details.open = true;
}

/** Text-model offset of the first content visible below `top` pixels of the viewport. */
export function offsetAtTop(root: HTMLElement, top = 0): number {
  const all = leaves(root);
  for (const leaf of all) {
    const rect = standing(leaf).getBoundingClientRect();
    // A browser may give what is folded away a place all the same.
    if (rect.bottom <= top || folded(leaf)) continue;
    // A tall leaf (a long code block) that starts above the line: estimate how far into it the
    // line falls, so the position is not set back to the leaf's start.
    if (rect.top < top && rect.height > 0) {
      const into = Math.floor((leafLength(leaf) * (top - rect.top)) / rect.height);
      return leafStart(leaf) + Math.min(into, Math.max(leafLength(leaf) - 1, 0));
    }
    return leafStart(leaf);
  }
  // Scrolled past the content (into the notes below it): the end, not the beginning.
  const last = all.at(-1);
  return last ? leafStart(last) + leafLength(last) : 0;
}

/**
 * Scrolls so the content at a text-model offset is at the top, out of the transcript it may be
 * folded away in. False if there is none.
 */
export function scrollToOffset(root: HTMLElement, offset: number): boolean {
  const leaf = leafAt(root, offset);
  if (!leaf) return false;
  // A place in a diagram's source is the diagram: only a highlight in it asks for the source.
  if (!leaf.closest("figure[data-diagram]")) unfold(leaf);
  standing(leaf).scrollIntoView({ block: "start" });
  return true;
}
