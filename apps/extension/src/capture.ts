/**
 * Page capture: the page as the owner sees it, so paywalled and script-heavy pages are saved as
 * rendered (decision 11). The DOM is serialised after scripts have run, with open shadow roots as
 * declarative templates, as the corpus pages were captured (decision 94).
 */
import { serialiseDocument } from "@library/extractor/serialise";
import {
  mergeXPosts,
  readXPosts,
  renderXCapture,
  selectThread,
  threadEnded,
} from "@library/extractor/x";
import { xPost } from "@library/schema/urls";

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

/** `reading` is called when the page has to be scrolled through to be read. */
export async function capturePage(
  exclude: Element | null,
  reading: () => void = () => {},
): Promise<string | null> {
  const url = location.href;
  if (xPost(new URL(url))) {
    reading();
    const thread = await captureXThread(url);
    if (thread) return thread;
  }
  return serialiseDocument(document, exclude);
}
