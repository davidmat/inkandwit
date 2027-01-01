/**
 * Posts of Bluesky and of the many servers whose posts are at `/@name/123` (decision 1639). Their
 * pages are an app's shell, so the API asks the service for the post and writes it, with the rest
 * of its author's thread, as a page of its own (`apps/api/src/integrations/posts.ts`), which is
 * read here. Any other page of a post is read from what it says about itself in its `<meta>`: the
 * post's words, its author and its date, without the thread.
 */
import type { Block } from "@library/schema";
import { blueskyPost, serverPost } from "@library/schema/urls";
import { htmlToBlocks } from "../blocks";
import { titleBlock } from "./thread";
import type { SiteExtractor, SiteResult } from "./types";

/** The mark of a page the API wrote: `<meta name="library-capture" content="posts">`. */
export const POSTS_CAPTURE = "posts";

/** A post's title, as an X post's is: who, where, and how it begins. */
export function postTitle(name: string, place: string, text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  const short = line.length > 100 ? `${line.slice(0, 99).trimEnd()}…` : line;
  return short ? `${name} on ${place}: "${short}"` : `${name} on ${place}`;
}

export const posts: SiteExtractor = {
  name: "site-posts",
  version: "1",
  matches: (url) => blueskyPost(url) !== null || serverPost(url) !== null,
  extract(document, url) {
    const meta = (name: string) =>
      document
        .querySelector(`meta[property="${name}"], meta[name="${name}"]`)
        ?.getAttribute("content")
        ?.trim() || undefined;
    return meta("library-capture") === POSTS_CAPTURE
      ? written(document, url, meta)
      : described(url, meta);
  },
};

type Meta = (name: string) => string | undefined;

function result(title: string, blocks: Block[], meta: Meta, author?: string): SiteResult {
  const published = meta("article:published_time") ?? meta("og:published_time");
  return {
    blocks: [titleBlock(title), ...blocks],
    title,
    type: "tweet",
    ...(author ? { author } : {}),
    ...(published ? { published } : {}),
    final: true,
  };
}

/** The page the API wrote. */
function written(document: Document, url: URL, meta: Meta): SiteResult | null {
  const main = document.querySelector("main");
  const title = document.querySelector("title")?.textContent?.trim();
  if (!main || !title) return null;
  // A name or a subject leads to a list on the server, which is nothing the post points at.
  for (const link of Array.from(main.querySelectorAll("a.mention, a.hashtag, a[rel~='tag']")))
    link.replaceWith(document.createTextNode(link.textContent ?? ""));
  const blocks = htmlToBlocks(main, { baseUrl: url.toString() });
  return result(title, blocks, meta, meta("author"));
}

/** What a service's own page says of the post it shows. */
function described(url: URL, meta: Meta): SiteResult | null {
  const text = meta("og:description");
  const who = meta("og:title");
  // An app's page keeps the tags of the page it was opened on: they must be this post's.
  const named = meta("og:url");
  if (!text || !who || !named || !meta("profile:username")) return null;
  try {
    if (new URL(named).pathname.toLowerCase() !== url.pathname.toLowerCase().replace(/\/$/, ""))
      return null;
  } catch {
    return null;
  }
  const blocks: Block[] = text
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => ({ type: "paragraph", content: [{ text: part }] }));
  // A small card's picture is the author's own, a large one's is the post's.
  const picture = meta("og:image");
  if (picture?.startsWith("https://") && meta("twitter:card") === "summary_large_image")
    blocks.push({ type: "image", src: picture, alt: meta("og:image:alt") ?? "" });
  const name = who.replace(/\s*\(@[^()]*\)$/, "") || who;
  const place = blueskyPost(url) ? "Bluesky" : url.hostname;
  return result(postTitle(name, place, text), blocks, meta, who);
}
