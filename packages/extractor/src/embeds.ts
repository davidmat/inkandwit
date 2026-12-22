/**
 * What other platforms put into a page (docs/mixed-media.md, step 4; decision 1061): a post of X,
 * Bluesky or Mastodon, and a gist. A post the page holds in words becomes a plain quotation, a
 * gist the page had drawn plain code, and what is still only the platform's script or frame a
 * card that links to it.
 */
import { replaceWithCard, replaceWithQuote } from "./embedded";

/** The language a file is written in, by its name. */
const LANGUAGES: Record<string, string> = {
  bat: "dos",
  cjs: "javascript",
  cs: "csharp",
  ex: "elixir",
  exs: "elixir",
  h: "c",
  hs: "haskell",
  js: "javascript",
  kt: "kotlin",
  md: "markdown",
  mjs: "javascript",
  mts: "typescript",
  pl: "perl",
  ps1: "powershell",
  py: "python",
  rb: "ruby",
  rs: "rust",
  sh: "bash",
  tf: "hcl",
  ts: "typescript",
  txt: "text",
  yml: "yaml",
};

/** A code block's language from its file's name, or null for a name that says none. */
export function languageOfFile(file: string): string | null {
  const base = file.trim().split("/").pop()?.toLowerCase() ?? "";
  if (/^(?:dockerfile|makefile)$/.test(base)) return base;
  const extension = /\.([\w+-]+)$/.exec(base)?.[1];
  return extension ? (LANGUAGES[extension] ?? extension) : null;
}

/** GitHub's table of a file's lines, a number and the code to each, as a code block. */
export function codeOfFile(table: Element, file: string): Element {
  const lines = Array.from(table.querySelectorAll("td.blob-code, td.js-file-line")).map(
    (cell) => cell.textContent ?? "",
  );
  const pre = table.ownerDocument.createElement("pre");
  pre.textContent = lines.join("\n");
  const language = languageOfFile(file);
  if (language) pre.setAttribute("data-lang", language);
  return pre;
}

const POSTS =
  "blockquote.twitter-tweet, blockquote.twitter-video, blockquote.bluesky-embed, blockquote.mastodon-embed";

/** A post's own address, without what the embed added to count its readers. */
function postAddress(href: string): string | null {
  try {
    const url = new URL(href);
    if (!/^https?:$/.test(url.protocol)) return null;
    const post =
      /\/(?:status(?:es)?|post)\/\w+\/?$/.test(url.pathname) || /^\/@[^/]+\/\d+/.test(url.pathname);
    if (!post) return null;
    return url.origin + url.pathname.replace(/\/embed$/, "");
  } catch {
    return null;
  }
}

/** Whether a link is only the way to the post or to its author on the platform. */
function platformLink(href: string): boolean {
  return /^https?:\/\/(?:(?:www\.|mobile\.)?(?:twitter|x)\.com|bsky\.app)\//i.test(href);
}

/**
 * An embedded post as a quotation of its words, with a last line for its author and the way to
 * it. One that holds no words (Mastodon's, and a post its page never filled) is that link alone.
 */
function quotePost(quote: Element): void {
  const document = quote.ownerDocument;
  const links = Array.from(quote.querySelectorAll("a[href]"));
  const last = links.map((a) => postAddress(a.getAttribute("href") ?? "")).findLast(Boolean);
  const post = last ?? postAddress(quote.getAttribute("data-embed-url") ?? "");
  const words = Array.from(quote.querySelectorAll("p")).filter((p) => p.textContent?.trim());
  if (!words.length) {
    if (!post) return;
    const by = Array.from(quote.querySelectorAll("*"))
      .map((el) => /^\s*post by (@\S+)\s*$/i.exec(el.textContent ?? "")?.[1])
      .find(Boolean);
    const link = document.createElement("a");
    link.setAttribute("href", post);
    link.textContent = by ? `Post by ${by}` : postTitle(post);
    const line = document.createElement("p");
    line.appendChild(link);
    const only = document.createElement("blockquote");
    only.appendChild(line);
    replaceWithQuote(quote, only);
    return;
  }
  for (const link of links) {
    const href = link.getAttribute("href") ?? "";
    if (platformLink(href)) link.setAttribute("href", href.replace(/[?#].*$/, ""));
  }
  const clean = document.createElement("blockquote");
  // What stands beside the words is the line that names the author and the day.
  let line: Element | null = null;
  for (const node of Array.from(quote.childNodes)) {
    if (node.nodeType === 1 && (node as Element).tagName === "P") {
      line = null;
      clean.appendChild(node);
      continue;
    }
    if (!line && !node.textContent?.trim()) continue;
    if (!line) {
      line = document.createElement("p");
      clean.appendChild(line);
    }
    line.appendChild(node);
  }
  replaceWithQuote(quote, clean);
}

function postTitle(post: string): string {
  const { hostname, pathname } = new URL(post);
  if (/(?:^|\.)(?:twitter|x)\.com$/.test(hostname)) {
    const handle = /^\/(\w+)\/status\//.exec(pathname)?.[1];
    return handle && handle !== "i" ? `Post by @${handle} on X` : "Post on X";
  }
  if (hostname === "bsky.app") {
    const handle = /^\/profile\/([^/]+)\//.exec(pathname)?.[1];
    return handle && !handle.startsWith("did:")
      ? `Post by @${handle} on Bluesky`
      : "Post on Bluesky";
  }
  const handle = /^\/(@[^/]+)\//.exec(pathname)?.[1];
  return handle ? `Post by ${handle} on ${hostname}` : `Post on ${hostname}`;
}

/** The post a platform's frame shows, or null for any other frame. */
export function framedPost(src: string): { url: string; title: string } | null {
  const { hostname, pathname, searchParams } = new URL(src);
  let post: string | null = null;
  if (/^platform\.(?:twitter|x)\.com$/.test(hostname) && /^\/embed\//i.test(pathname)) {
    const id = searchParams.get("id") ?? "";
    if (/^\d+$/.test(id)) post = `https://x.com/i/status/${id}`;
  } else if (hostname === "embed.bsky.app") {
    const uri = /^\/embed\/(did:[\w:.%-]+)\/app\.bsky\.feed\.post\/(\w+)$/.exec(pathname);
    if (uri) post = `https://bsky.app/profile/${uri[1]}/post/${uri[2]}`;
  } else if (/^\/(?:@[^/]+|users\/[^/]+\/statuses)\/\d+\/embed$/.test(pathname)) {
    // Mastodon runs on any host; this address is how each of them embeds a post.
    post = `https://${hostname}${pathname.replace(/\/embed$/, "")}`;
  }
  return post === null ? null : { url: post, title: postTitle(post) };
}

/** A gist's script: `https://gist.github.com/<user>/<id>.js`, for one file with `?file=<name>`. */
function gistOf(src: string): { id: string; url: string; title: string } | null {
  let url: URL;
  try {
    url = new URL(src, "https://gist.github.com");
  } catch {
    return null;
  }
  const path = /^\/(?:([\w-]+)\/)?([0-9a-f]{5,})(?:\/[0-9a-f]{40})?\.js$/i.exec(url.pathname);
  if (url.hostname !== "gist.github.com" || !path) return null;
  const [, user, id = ""] = path;
  const file = url.searchParams.get("file");
  const by = user ? `Gist by ${user}` : "Gist";
  const anchor = file ? `#file-${file.toLowerCase().replace(/[^a-z0-9_]+/g, "-")}` : "";
  return {
    id,
    url: `https://gist.github.com/${user ? `${user}/` : ""}${id}${anchor}`,
    title: file ? `${file} (${by})` : by,
  };
}

function normaliseGists(document: Document): void {
  const drawn = Array.from(document.querySelectorAll(".gist")).filter((gist) =>
    gist.querySelector(".gist-file"),
  );
  for (const script of Array.from(document.querySelectorAll('script[src*="gist.github.com"]'))) {
    const gist = gistOf(script.getAttribute("src") ?? "");
    if (!gist || script.closest("head, noscript, template")) continue;
    // The script stays beside what it drew; the line under each file links to the gist.
    if (drawn.some((made) => made.querySelector(`.gist-meta a[href*="${gist.id}"]`)))
      script.remove();
    else replaceWithCard(script, gist.url, gist.title);
  }
  for (const gist of drawn) {
    for (const file of Array.from(gist.querySelectorAll(".gist-file"))) {
      const meta = file.querySelector(".gist-meta");
      const named = Array.from(meta?.querySelectorAll("a") ?? []).find((link) =>
        /#file-/.test(link.getAttribute("href") ?? ""),
      )?.textContent;
      for (const table of Array.from(file.querySelectorAll("table"))) {
        if (!table.querySelector("td.blob-code, td.js-file-line")) continue;
        const path = table.getAttribute("data-tagsearch-path") ?? named ?? "";
        table.replaceWith(codeOfFile(table, path));
      }
      meta?.remove();
      for (const el of Array.from(file.querySelectorAll("template, style, link"))) el.remove();
    }
  }
}

/** Puts plain content in the place of every embedded post and gist. */
export function normaliseEmbeds(document: Document): void {
  for (const quote of Array.from(document.querySelectorAll(POSTS))) quotePost(quote);
  normaliseGists(document);
}
