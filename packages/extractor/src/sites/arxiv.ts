import type { Block, Inline } from "@library/schema";
import { htmlToBlocks, inlineContent } from "../blocks";
import { factLine, titleBlock, words } from "./thread";
import type { SiteExtractor } from "./types";

/**
 * An arXiv abstract page: title, authors and abstract, without their "Title:" style labels, then
 * the ways to the paper itself and what it is about (decision 1637).
 */
export const arxiv: SiteExtractor = {
  name: "site-arxiv",
  version: "2",
  matches: (url) => /(^|\.)arxiv\.org$/.test(url.hostname) && url.pathname.startsWith("/abs/"),
  extract(document, url) {
    const abs = document.querySelector("#abs");
    if (!abs) return null;
    for (const label of Array.from(abs.querySelectorAll(".descriptor"))) label.remove();
    const title = words(abs.querySelector("h1.title"));
    if (!title) return null;
    const blocks: Block[] = [titleBlock(title)];
    const authors = abs.querySelector(".authors");
    if (authors)
      blocks.push({ type: "paragraph", content: inlineContent(authors, url.toString()) });
    const abstract = abs.querySelector("blockquote.abstract");
    if (abstract) blocks.push(...htmlToBlocks(abstract, { baseUrl: url.toString() }));
    const ways = paper(document, url);
    if (ways.length)
      blocks.push({ type: "paragraph", content: [{ text: "Read the paper: " }, ...ways] });
    blocks.push(
      ...factLine([words(abs.querySelector(".comments")), words(abs.querySelector(".subjects"))]),
    );
    const published = document
      .querySelector('meta[name="citation_date"]')
      ?.getAttribute("content")
      ?.replaceAll("/", "-");
    return { blocks, title, ...(published ? { published } : {}) };
  },
};

/** Links to the paper: its PDF, and the web page arXiv makes of it where there is one. */
function paper(document: Document, url: URL): Inline[] {
  const pdf =
    document.querySelector('meta[name="citation_pdf_url"]')?.getAttribute("content") ??
    document.querySelector('a[href^="/pdf/"]')?.getAttribute("href");
  const html = Array.from(document.querySelectorAll("a[href]"))
    .map((a) => a.getAttribute("href") ?? "")
    .find((href) => /^(?:https:\/\/arxiv\.org)?\/html\/\d/.test(href));
  const ways = [
    ["PDF", pdf],
    ["web page", html],
  ].flatMap(([text, href]): Inline[] =>
    text && href ? [{ text, href: new URL(href, url).href }] : [],
  );
  return ways.flatMap((way, i) => (i ? [{ text: " or " }, way] : [way]));
}
