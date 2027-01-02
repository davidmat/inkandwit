/**
 * What is selected of an Encyclopedia page's text, as the page's words have it (#928): without the
 * numbers of its citations and without its figures, with a space between its blocks. That is how
 * the API finds a comment's passage again (`pageWords` in `@library/reader`).
 */

/** What is drawn in the text and is none of its words. */
const NOT_WORDS = "sup, figure";
const BLOCKS = "p, li, h2";

export interface SelectedWords {
  words: string;
  /** How many characters of the page's words stand before them: which of two same passages it is. */
  before: number;
}

const folded = (text: string) => text.replace(/\s+/g, " ");

/** The words of `root` that are selected; null when none are, or the selection is elsewhere. */
export function selectedWords(
  root: HTMLElement,
  selection: Selection | null,
): SelectedWords | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  // It begins or ends in the text: everything on the page selected is no passage of it.
  if (!root.contains(selection.anchorNode) && !root.contains(selection.focusNode)) return null;
  const range = selection.getRangeAt(0);
  const texts = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let before = "";
  let words = "";
  let block: Element | null = null;
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const parent = node.parentElement;
    if (!parent || parent.closest(NOT_WORDS)) continue;
    const mine = parent.closest(BLOCKS);
    const gap = block && mine !== block ? " " : "";
    block = mine;
    const text = node.textContent ?? "";
    const from = node === range.startContainer ? range.startOffset : 0;
    const to = node === range.endContainer ? range.endOffset : text.length;
    if (!range.intersectsNode(node) || from >= to) {
      if (!words) before += gap + text;
      continue;
    }
    if (words) words += gap;
    else before += gap + text.slice(0, from);
    words += text.slice(from, to);
  }
  if (!words.trim()) return null;
  // The space a selection begins with belongs to what is before it.
  const lead = /^\s*/.exec(words)?.[0] ?? "";
  return { words: folded(words).trim(), before: folded(before + lead).length };
}
