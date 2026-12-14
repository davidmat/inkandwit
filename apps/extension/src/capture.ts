/**
 * Page capture: the page as the owner sees it, so paywalled and script-heavy pages are saved as
 * rendered (decision 11). The DOM is serialised after scripts have run, with open shadow roots as
 * declarative templates, as the corpus pages were captured (decision 94).
 */
import {
  mergeXPosts,
  readXPosts,
  renderXCapture,
  selectThread,
  threadEnded,
} from "@library/extractor/x";
import { MAX_PAGE_HTML } from "@library/schema/inline";
import { xPost } from "@library/schema/urls";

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

/** The rendered document as HTML, without the extension's own interface. */
export function serialiseDocument(document: Document, exclude: Element | null): string | null {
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
    if (html.length > MAX_CAPTURE) html = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "");
    // Still too large: the page is saved by its address instead of failing (#267).
    return html.length > MAX_PAGE_HTML ? null : html;
  } finally {
    if (exclude && parent) parent.insertBefore(exclude, next);
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * X keeps only the posts near the viewport in the DOM, so the conversation is scrolled from the
 * top and read as it renders until the author's thread ends (decision 116).
 */
export async function captureXThread(url: string, settleMs = 350): Promise<string | null> {
  const start = window.scrollY;
  let posts: ReturnType<typeof readXPosts> = [];
  try {
    // Read from the top only: a reply in view where the owner had scrolled to would otherwise
    // be read first and end the thread before its middle is reached (#269).
    window.scrollTo(0, 0);
    await wait(settleMs);
    let idle = 0;
    for (let step = 0; step < 80; step++) {
      const before = posts.length;
      posts = mergeXPosts(posts, readXPosts(document));
      if (threadEnded(posts, url)) break;
      const root = document.scrollingElement ?? document.documentElement;
      const atBottom = window.innerHeight + window.scrollY >= root.scrollHeight - 2;
      idle = posts.length === before ? idle + 1 : 0;
      if ((atBottom && idle >= 3) || idle >= 8) break;
      window.scrollBy(0, Math.round(window.innerHeight * 0.8));
      await wait(settleMs);
    }
  } finally {
    window.scrollTo(0, start);
  }
  const thread = selectThread(posts, url);
  return thread.length ? renderXCapture(thread, url) : null;
}

export async function capturePage(exclude: Element | null): Promise<string | null> {
  const url = location.href;
  if (xPost(new URL(url))) {
    const thread = await captureXThread(url);
    if (thread) return thread;
  }
  return serialiseDocument(document, exclude);
}
