import type { Block } from "@library/schema";
import { htmlToBlocks } from "../blocks";
import { type ThreadPost, threadBlocks, titleBlock, words } from "./thread";
import type { SiteExtractor } from "./types";

/**
 * A Hacker News discussion: the submission with its link and its text, then every comment with its
 * author, set below what it answers (decision 1634).
 */
export const hackerNews: SiteExtractor = {
  name: "site-hacker-news",
  version: "2",
  matches: (url) => url.hostname === "news.ycombinator.com" && url.pathname === "/item",
  extract(document, url) {
    const link = document.querySelector(".fatitem .titleline > a");
    const title = words(link);
    if (!link || !title) return null;
    const base = { baseUrl: url.toString() };
    const blocks: Block[] = [titleBlock(title)];
    const story = address(link.getAttribute("href"), url);
    if (story && !samePage(story, url))
      blocks.push({
        type: "paragraph",
        content: [
          { text: words(document.querySelector(".fatitem .sitestr")) || story, href: story },
        ],
      });
    const text = document.querySelector(".fatitem .toptext");
    if (text) blocks.push(...htmlToBlocks(text, base));
    const posts: ThreadPost[] = [];
    for (const comment of Array.from(document.querySelectorAll(".comment-tree .comtr"))) {
      const body = comment.querySelector(".commtext");
      if (!body) continue;
      for (const reply of Array.from(body.querySelectorAll(".reply"))) reply.remove();
      posts.push({
        author: words(comment.querySelector('.comhead a[href^="user?id="], .comhead .hnuser')),
        depth: Number(comment.querySelector("td.ind")?.getAttribute("indent")) || 0,
        blocks: htmlToBlocks(body, base),
      });
    }
    blocks.push(...threadBlocks(posts));
    const author = words(
      document.querySelector('.fatitem .subtext a[href^="user?id="], .fatitem .subtext .hnuser'),
    );
    const published = document.querySelector(".fatitem .age")?.getAttribute("title") ?? undefined;
    return { blocks, title, ...(author ? { author } : {}), ...(published ? { published } : {}) };
  },
};

function address(href: string | null, base: URL): string | null {
  try {
    const url = new URL(href ?? "", base);
    return /^https?:$/.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/** A question to the site ("Ask HN") links to itself. */
function samePage(href: string, url: URL): boolean {
  const other = new URL(href);
  return other.hostname === url.hostname && other.pathname === url.pathname;
}
