/**
 * A page as the browser shows it, for the Chrome extension and the iPhone app's share sheet
 * (decision 11). It runs in the page, so it imports nothing but a constant.
 */
import { MAX_PAGE_HTML } from "@library/schema/inline";

/** Captures above this size drop their scripts and styles (the API accepts up to 20 MB). */
const MAX_CAPTURE = 15_000_000;

function openShadowRoots(root: ParentNode, found: ShadowRoot[] = []): ShadowRoot[] {
  for (const el of Array.from(root.querySelectorAll("*"))) {
    if (el.shadowRoot) {
      found.push(el.shadowRoot);
      openShadowRoots(el.shadowRoot, found);
    }
  }
  return found;
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

/**
 * The rendered document as HTML, without the extension's own interface. A share sheet has little
 * memory, so it asks for less than the API takes (`limit`).
 */
export function serialiseDocument(
  document: Document,
  exclude: Element | null,
  limit = MAX_PAGE_HTML,
): string | null {
  const parent = exclude?.parentNode ?? null;
  const next = exclude?.nextSibling ?? null;
  exclude?.remove();
  try {
    const root = document.documentElement;
    const inner = root.getHTML({
      serializableShadowRoots: true,
      shadowRoots: openShadowRoots(document),
    });
    const attributes = Array.from(root.attributes)
      .map((attr) => ` ${attr.name}="${escapeAttribute(attr.value)}"`)
      .join("");
    let html = `<!DOCTYPE html>\n<html${attributes}>${inner}</html>`;
    if (html.length > Math.min(limit, MAX_CAPTURE))
      html = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "");
    // Still too large: the page is saved by its address instead of failing (#267).
    return html.length > limit ? null : html;
  } finally {
    if (exclude && parent) parent.insertBefore(exclude, next);
  }
}
