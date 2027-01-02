/**
 * X (Twitter) threads. A save captures the author's whole thread, quoted posts and media as one
 * item (decision 14).
 *
 * X renders a conversation as a virtualised list: only the posts near the viewport exist in the
 * DOM. The extension therefore scrolls the conversation, reads posts with `readXPosts` as they
 * appear, and sends a capture document made by `renderXCapture`, which holds the thread both as
 * readable HTML (the snapshot) and as JSON. The server-side extractor reads the JSON when it is
 * there and reads the page itself otherwise (a server fetch or an older capture).
 *
 * Plain DOM code with no dependencies, so it runs in the browser and on linkedom. It reads both
 * of X's current page structures: the signed-in app (`data-testid` attributes) and the signed-out
 * one (no test IDs; post text in a `div[lang]`).
 */
import type { Block, Inline } from "@library/schema";
import { xPost } from "@library/schema/urls";
import { htmlToBlocks } from "../blocks";
import type { SiteExtractor } from "./types";

/** A run of post text; `href` when it is a link. Line breaks are "\n" inside text. */
export interface XRun {
  text: string;
  href?: string;
}

export interface XMedia {
  kind: "image" | "video";
  /** The image, or the video's poster frame. */
  src: string;
  alt: string;
  /**
   * The video's file, when the X API named one (decision 1044). A page on x.com plays from a
   * `blob:` address, which plays nowhere else, so a post read from the page has the poster alone.
   */
  file?: string;
  /** The video's length in seconds. */
  duration?: number;
  /** A silent clip that repeats: what X calls a GIF. */
  loop?: boolean;
  /** Its size in pixels, as the X API gives it. */
  width?: number;
  height?: number;
  /**
   * Set on a video the X API was asked the file of (decision 1058), whether it named one or not.
   * A kept video without it was read before files were asked for, and is read again.
   */
  asked?: 1;
}

export interface XPostData {
  id: string;
  url: string;
  handle: string;
  name: string | null;
  /** ISO 8601, when the page shows it. */
  time: string | null;
  /** Paragraphs of runs. */
  text: XRun[][];
  media: XMedia[];
  /** A link card (an article the post links to). */
  card: { url: string; title: string | null } | null;
  /** An X Article (long-form post), when the post is one. */
  article?: XArticle | null;
  /** A poll, with its votes as they were when the post was read (decision 1905). */
  poll?: XPoll | null;
  quoted: XPostAlone | null;
  /** The post of somebody else that this one answers, one level up (decision 1905). */
  answers?: XPostAlone | null;
  /**
   * What is known to be missing from the thread around this post (decision 1903): the posts
   * before it, the posts after it, or perhaps some after it, when X did not say.
   */
  missing?: "before" | "after" | "unknown";
}

/** A post shown inside another: what it quotes or answers itself is left out. */
export type XPostAlone = Omit<XPostData, "quoted" | "answers" | "missing">;

export interface XPoll {
  options: { label: string; votes: number }[];
  /** Still open for votes when it was read. */
  open: boolean;
}

/**
 * An X Article: its title, cover and body. The body is kept as plain HTML (paragraphs, headings,
 * quotes, lists, links, figures), cleaned of X's markup, and becomes blocks on the server.
 */
export interface XArticle {
  title: string | null;
  cover: string | null;
  html: string;
  /** How the X API reader laid the Article out; 3 since its videos play (decision 1044). */
  layout?: number;
}

const ORIGIN = "https://x.com";
const STATUS_PATH = /^\/(\w{1,15})\/status\/(\d+)(?:\/|$)/;
const PROFILE_PATH = /^\/(\w{1,15})\/?$/;
const TEXT = '[data-testid="tweetText"], div[lang]';
const MEDIA_IMAGE =
  /pbs\.twimg\.com\/(media|amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\//;
/** Pages on x.com that look like profiles but are not. */
const NOT_PROFILES = new Set([
  "home",
  "explore",
  "notifications",
  "messages",
  "search",
  "i",
  "settings",
  "compose",
  "login",
  "signup",
  "tos",
  "privacy",
]);

function pathOf(href: string | null): string | null {
  if (!href) return null;
  try {
    const url = new URL(href, ORIGIN);
    return /(^|\.)(x|twitter)\.com$/.test(url.hostname) ? url.pathname : null;
  } catch {
    return null;
  }
}

function absolute(href: string): string {
  try {
    return new URL(href, ORIGIN).toString();
  } catch {
    return href;
  }
}

/** X's own short address, which says nothing of where it leads. */
const SHORT_LINK = /^https?:\/\/t\.co\//i;

/**
 * Where a link in a post leads. X links its own short address and writes the real one as the
 * link's text: the scheme and what does not fit the line are there too, hidden. So a text that
 * begins with the scheme is the whole address (decision 1901).
 */
function target(link: Element): string {
  const href = absolute(link.getAttribute("href") as string);
  if (!SHORT_LINK.test(href)) return href;
  const text = linkText(link).trim();
  return /^https?:\/\/[^\s…]+$/i.test(text) && !SHORT_LINK.test(text) && URL.canParse(text)
    ? text
    : href;
}

function linkText(link: Element): string {
  return (link.textContent ?? "").replace(/…$/, "");
}

/**
 * The part of a post that belongs to a quoted post: a nested article (signed out) or the
 * clickable box X draws around it (signed in).
 */
function quoteBoxes(post: Element): Element[] {
  const boxes: Element[] = [];
  for (const el of Array.from(post.querySelectorAll('article, div[role="link"]'))) {
    if (boxes.some((box) => box.contains(el))) continue;
    const hasText = el.querySelector(TEXT) !== null || el.matches(TEXT);
    const hasAuthor =
      el.querySelector('[data-testid="User-Name"]') !== null || el.tagName === "ARTICLE";
    if (hasText || hasAuthor) boxes.push(el);
  }
  return boxes;
}

function outside(el: Element, boxes: Element[]): boolean {
  return !boxes.some((box) => box.contains(el));
}

/** Text elements that are not inside another text element. */
function textElements(root: Element): Element[] {
  const all = Array.from(root.querySelectorAll(TEXT));
  return all.filter((el) => !all.some((other) => other !== el && other.contains(el)));
}

/** A post's text as paragraphs of runs: emoji images become their text, links keep their target. */
export function postText(el: Element): XRun[][] {
  const runs: XRun[] = [];
  const push = (text: string, href?: string) => {
    if (!text) return;
    const last = runs.at(-1);
    if (last && !href && !last.href) last.text += text;
    else runs.push(href ? { text, href } : { text });
  };
  const walk = (node: Node) => {
    if (node.nodeType === 3) return push(node.textContent ?? "");
    if (node.nodeType !== 1) return;
    const element = node as Element;
    const tag = element.tagName;
    if (tag === "BR") return push("\n");
    if (tag === "IMG") return push(element.getAttribute("alt") ?? "");
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "SVG") return;
    if (tag === "A" && element.getAttribute("href")) {
      return push(linkText(element), target(element));
    }
    for (const child of Array.from(element.childNodes)) walk(child);
  };
  walk(el);
  // Paragraphs are separated by blank lines; single line breaks stay inside a paragraph.
  const paragraphs: XRun[][] = [[]];
  for (const run of runs) {
    const pieces = run.href ? [run.text] : run.text.split(/\n[ \t]*\n+/);
    pieces.forEach((piece, i) => {
      if (i > 0) paragraphs.push([]);
      if (piece)
        (paragraphs.at(-1) as XRun[]).push(run.href ? { ...run, text: piece } : { text: piece });
    });
  }
  return paragraphs
    .map((paragraph) => trimRuns(paragraph))
    .filter((paragraph) => paragraph.length > 0);
}

function trimRuns(runs: XRun[]): XRun[] {
  const out = runs.map((run) => ({ ...run }));
  const first = out[0];
  if (first && !first.href) first.text = first.text.replace(/^\s+/, "");
  const last = out.at(-1);
  if (last && !last.href) last.text = last.text.replace(/\s+$/, "");
  return out.filter((run) => run.text.length > 0);
}

function media(root: Element, boxes: Element[]): XMedia[] {
  const found: XMedia[] = [];
  const seen = new Set<string>();
  for (const el of Array.from(root.querySelectorAll("img, video"))) {
    if (!outside(el, boxes)) continue;
    // An Article's cover and figures are read with the Article.
    if (el.closest("[data-article-part]")) continue;
    if (el.tagName === "VIDEO") {
      const poster = el.getAttribute("poster");
      if (poster && !seen.has(poster)) {
        seen.add(poster);
        found.push({ kind: "video", src: poster, alt: el.getAttribute("aria-label") ?? "Video" });
      }
      continue;
    }
    const src = el.getAttribute("src") ?? "";
    if (!MEDIA_IMAGE.test(src) || seen.has(src)) continue;
    // A video's poster also appears as an <img> in some layouts: one entry per poster.
    seen.add(src);
    const video = /video_thumb\//.test(src);
    found.push({
      kind: video ? "video" : "image",
      src,
      alt: el.getAttribute("alt") || (video ? "Video" : "Image"),
    });
  }
  return found;
}

function card(root: Element, boxes: Element[]): XPostData["card"] {
  const wrapper = Array.from(root.querySelectorAll('[data-testid="card.wrapper"]')).find((el) =>
    outside(el, boxes),
  );
  const link = wrapper?.querySelector("a[href]");
  if (!wrapper || !link) return null;
  const title =
    wrapper.querySelector(
      '[data-testid="card.layoutLarge.detail"] span, [data-testid="card.layoutSmall.detail"] span',
    )?.textContent ??
    link.getAttribute("aria-label") ??
    null;
  // The card links the short address too: the same link in the post's text says where it leads.
  const href = absolute(link.getAttribute("href") as string);
  const same = Array.from(root.querySelectorAll("a[href]")).find(
    (a) =>
      outside(a, boxes) &&
      !wrapper.contains(a) &&
      absolute(a.getAttribute("href") as string) === href,
  );
  return { url: same ? target(same) : target(link), title: title?.trim() || null };
}

/** Reads one post (or a quoted post's box) from the page. */
function readPost(root: Element, boxes: Element[], fallbackUrl?: string): XPostAlone | null {
  // Links inside an Article's text (another post it cites) are not the post's own.
  const links = Array.from(root.querySelectorAll("a[href]")).filter(
    (a) => outside(a, boxes) && !a.closest("[data-article-part]"),
  );
  // The permalink: the status link around the post's time, else the first status link.
  const statusLinks = links.filter((a) => STATUS_PATH.test(pathOf(a.getAttribute("href")) ?? ""));
  const permalink = statusLinks.find((a) => a.querySelector("time")) ?? statusLinks[0];
  const statusPath =
    pathOf(permalink?.getAttribute("href") ?? null) ?? (fallbackUrl ? pathOf(fallbackUrl) : null);
  const status = statusPath?.match(STATUS_PATH);

  const userName = Array.from(root.querySelectorAll('[data-testid="User-Name"]')).find((el) =>
    outside(el, boxes),
  );
  const profileLinks = (userName ? Array.from(userName.querySelectorAll("a[href]")) : links).filter(
    (a) => {
      const match = (pathOf(a.getAttribute("href")) ?? "").match(PROFILE_PATH);
      return match?.[1] !== undefined && !NOT_PROFILES.has(match[1].toLowerCase());
    },
  );
  const handle =
    status?.[1] ??
    (pathOf(profileLinks[0]?.getAttribute("href") ?? null) ?? "").match(PROFILE_PATH)?.[1];
  if (!status?.[2] || !handle) return null;
  const name =
    profileLinks
      .map((a) => (a.textContent ?? "").replace(/\s+/g, " ").trim())
      .find((text) => text.length > 0 && !text.startsWith("@")) ?? null;

  const textEl = textElements(root).find((el) => outside(el, boxes));
  const time = Array.from(root.querySelectorAll("time[datetime]")).find((el) => outside(el, boxes));
  return {
    id: status[2],
    url: `${ORIGIN}/${handle}/status/${status[2]}`,
    handle,
    name,
    time: time?.getAttribute("datetime") ?? null,
    text: textEl ? postText(textEl) : [],
    media: media(root, boxes),
    card: card(root, boxes),
    article: readArticle(root, boxes),
  };
}

/** Attributes an Article's body keeps; the rest is X's styling and state. */
const ARTICLE_ATTRIBUTES = new Set(["href", "src", "alt", "title"]);

/** An Article's body element, cleaned: X's scripts, styles, controls and attributes removed. */
function cleanArticleHtml(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  for (const junk of Array.from(copy.querySelectorAll("script, style, svg, button, iframe")))
    junk.remove();
  for (const node of [copy, ...Array.from(copy.querySelectorAll("*"))]) {
    for (const attribute of Array.from(node.attributes)) {
      if (!ARTICLE_ATTRIBUTES.has(attribute.name)) node.removeAttribute(attribute.name);
      else if (attribute.name === "href" || attribute.name === "src") {
        const url = absolute(attribute.value);
        if (/^https?:/i.test(url)) node.setAttribute(attribute.name, url);
        else node.removeAttribute(attribute.name);
      }
    }
  }
  return copy.innerHTML.trim();
}

/** A figure between an Article's body parts: a video becomes its poster, an image stays. */
function articleFigure(figure: Element): string {
  const video = figure.querySelector("video[poster]");
  const caption = figure.querySelector("figcaption")?.textContent?.trim() ?? "";
  const captionHtml = (text: string) =>
    text ? `<figcaption>${escapeHtml(text)}</figcaption>` : "";
  if (video) {
    const poster = absolute(video.getAttribute("poster") as string);
    return `<figure><img src="${escapeHtml(poster)}" alt="Video">${captionHtml(caption || "Video")}</figure>`;
  }
  const image = figure.querySelector("img[src]");
  if (!image) return "";
  const src = absolute(image.getAttribute("src") as string);
  return `<figure><img src="${escapeHtml(src)}" alt="${escapeHtml(image.getAttribute("alt") ?? "")}">${captionHtml(caption)}</figure>`;
}

/**
 * The Article in a post (X's long-form posts, Dec 2026 markup): `data-article-part` marks the
 * cover, title and body; the body holds one or more `data-article-body-html` parts with figures
 * (videos) between them.
 */
function readArticle(root: Element, boxes: Element[]): XArticle | null {
  const body = Array.from(root.querySelectorAll('[data-article-part="body"]')).find((el) =>
    outside(el, boxes),
  );
  if (!body) return null;
  const title = root.querySelector('[data-article-part="title"]')?.textContent?.trim() || null;
  const coverSrc = root.querySelector('[data-article-part="cover"] img')?.getAttribute("src");
  const parts: string[] = [];
  const walk = (el: Element) => {
    for (const child of Array.from(el.children)) {
      if (child.hasAttribute("data-article-body-html")) parts.push(cleanArticleHtml(child));
      else if (child.tagName === "FIGURE") parts.push(articleFigure(child));
      else if (child.tagName !== "STYLE" && child.tagName !== "SCRIPT") walk(child);
    }
  };
  walk(body);
  const html = parts.filter(Boolean).join("\n");
  if (!html && !title) return null;
  return { title, cover: coverSrc ? absolute(coverSrc) : null, html };
}

/** Every post on an X page, in page order, with its quoted post. */
export function readXPosts(document: Document): XPostData[] {
  const posts: XPostData[] = [];
  const seen = new Set<string>();
  const articles = Array.from(document.querySelectorAll("article")).filter(
    (article) => !article.parentElement?.closest("article"),
  );
  for (const article of articles) {
    const boxes = quoteBoxes(article);
    const post = readPost(article, boxes);
    if (!post || seen.has(post.id)) continue;
    seen.add(post.id);
    let quoted: XPostData["quoted"] = null;
    const box = boxes[0];
    if (box) {
      const inner = quoteBoxes(box).filter((el) => el !== box);
      quoted = readPost(box, inner) ?? readQuoteWithoutLink(box, inner);
    }
    posts.push({ ...post, quoted });
  }
  return posts;
}

/** Signed in, X draws a quoted post without a link to it: keep its author and text. */
function readQuoteWithoutLink(box: Element, inner: Element[]): XPostData["quoted"] {
  const textEl = textElements(box).find((el) => outside(el, inner));
  const userName = box.querySelector('[data-testid="User-Name"]');
  const handleText = Array.from(userName?.querySelectorAll("span") ?? [])
    .map((span) => span.textContent?.trim() ?? "")
    .find((text) => /^@\w{1,15}$/.test(text));
  if (!textEl && !handleText) return null;
  const name =
    Array.from(userName?.querySelectorAll("span") ?? [])
      .map((span) => span.textContent?.replace(/\s+/g, " ").trim() ?? "")
      .find((text) => text.length > 0 && !text.startsWith("@") && text !== "·") ?? null;
  return {
    id: "",
    url: "",
    handle: handleText?.slice(1) ?? "",
    name,
    time: box.querySelector("time[datetime]")?.getAttribute("datetime") ?? null,
    text: textEl ? postText(textEl) : [],
    media: media(box, inner),
    card: null,
  };
}

/**
 * Merges posts read at different scroll positions into one list in conversation order. A post
 * seen for the first time goes after the post that preceded it in the reading where it appeared.
 */
export function mergeXPosts(known: XPostData[], reading: XPostData[]): XPostData[] {
  const merged = [...known];
  const index = new Map(merged.map((post, i) => [post.id, i]));
  let previous = -1;
  for (const post of reading) {
    const at = index.get(post.id);
    if (at !== undefined) {
      previous = at;
      continue;
    }
    merged.splice(previous + 1, 0, post);
    previous += 1;
    index.clear();
    for (const [i, p] of merged.entries()) index.set(p.id, i);
  }
  return merged;
}

/**
 * The thread a URL points at: the unbroken run of posts by the focal post's author that contains
 * the focal post. Replies by others end it.
 */
export function selectThread(posts: XPostData[], url: string): XPostData[] {
  const target = xPost(new URL(url));
  const focal = posts.findIndex((post) => post.id === target?.id);
  const start =
    focal >= 0
      ? focal
      : posts.findIndex((post) => post.handle.toLowerCase() === target?.handle.toLowerCase());
  if (start < 0) return [];
  const author = (posts[start] as XPostData).handle.toLowerCase();
  let first = start;
  while (first > 0 && (posts[first - 1] as XPostData).handle.toLowerCase() === author) first--;
  let last = start;
  while (last < posts.length - 1 && (posts[last + 1] as XPostData).handle.toLowerCase() === author)
    last++;
  return posts.slice(first, last + 1);
}

/** Whether reading further down the page can still add to the thread. */
export function threadEnded(posts: XPostData[], url: string): boolean {
  const thread = selectThread(posts, url);
  const last = thread.at(-1);
  if (!last) return false;
  return posts.findIndex((post) => post.id === last.id) < posts.length - 1;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * A video's file as the element the extractor turns into a `video` block: its poster, its length
 * (as MediaWiki writes it) and whether it is a silent clip that repeats.
 */
export function xVideoHtml(video: {
  file: string;
  src: string;
  duration?: number;
  loop?: boolean;
  width?: number;
  height?: number;
}): string {
  const attributes = [
    `src="${escapeHtml(video.file)}"`,
    `poster="${escapeHtml(video.src)}"`,
    video.duration ? `data-durationhint="${video.duration}"` : "",
    video.loop ? "loop muted" : "controls",
    xSize(video).trim(),
    'preload="none"',
  ].filter(Boolean);
  return `<video ${attributes.join(" ")}></video>`;
}

/** The size of a picture or a video as attributes, or nothing where X gives none. */
export function xSize({ width, height }: { width?: number; height?: number }): string {
  return width && height ? ` width="${Number(width)}" height="${Number(height)}"` : "";
}

function runsHtml(runs: XRun[]): string {
  return runs
    .map((run) => {
      const text = escapeHtml(run.text).replace(/\n/g, "<br>");
      return run.href ? `<a href="${escapeHtml(run.href)}">${text}</a>` : text;
    })
    .join("");
}

function postHtml(post: XPostAlone): string {
  const who = `${escapeHtml(post.name ?? post.handle)} <span>@${escapeHtml(post.handle)}</span>`;
  const time = post.time
    ? ` <time datetime="${escapeHtml(post.time)}">${escapeHtml(post.time)}</time>`
    : "";
  const header = post.url
    ? `<header><a href="${escapeHtml(post.url)}">${who}</a>${time}</header>`
    : `<header>${who}${time}</header>`;
  const text = post.text.map((p) => `<p>${runsHtml(p)}</p>`).join("");
  const media = post.media
    .map(
      (m) =>
        `<figure data-kind="${m.kind}">${
          m.file
            ? xVideoHtml({ ...m, file: m.file })
            : `<img src="${escapeHtml(m.src)}" alt="${escapeHtml(m.alt)}"${xSize(m)}>`
        }</figure>`,
    )
    .join("");
  const card = post.card
    ? `<p><a href="${escapeHtml(post.card.url)}">${escapeHtml(post.card.title ?? post.card.url)}</a></p>`
    : "";
  const poll = post.poll
    ? `<ul data-poll>${pollLines(post.poll)
        .map((line) => `<li>${escapeHtml(line)}</li>`)
        .join("")}</ul><p>${escapeHtml(pollVotes(post.poll))}</p>`
    : "";
  const article = post.article
    ? `<section data-article>${post.article.title ? `<h2>${escapeHtml(post.article.title)}</h2>` : ""}${
        post.article.cover
          ? `<img src="${escapeHtml(post.article.cover)}" alt="Article cover">`
          : ""
      }${post.article.html}</section>`
    : "";
  return header + text + poll + media + card + article;
}

/** A poll's options with their share of the votes. */
function pollLines({ options }: XPoll): string[] {
  const all = options.reduce((sum, { votes }) => sum + votes, 0);
  return options.map(({ label, votes }) =>
    all ? `${label}: ${Math.round((votes / all) * 100)}%` : label,
  );
}

function pollVotes({ options, open }: XPoll): string {
  const all = options.reduce((sum, { votes }) => sum + votes, 0);
  const votes = `${all.toLocaleString("en")} ${all === 1 ? "vote" : "votes"}`;
  return open ? `Poll, still open when it was saved: ${votes}.` : `Poll: ${votes}.`;
}

/** The first characters of a line, whole ones: an emoji is never cut in two. */
function shortened(line: string, most: number): string {
  const characters = Array.from(new Intl.Segmenter().segment(line), ({ segment }) => segment);
  return characters.length > most
    ? `${characters
        .slice(0, most - 1)
        .join("")
        .trimEnd()}…`
    : line;
}

export function xTitle(thread: XPostData[]): string {
  const first = thread[0];
  if (!first) return "Post on X";
  // An Article is saved under its own title (acceptance round 1).
  if (first.article?.title) return first.article.title;
  const line = (first.text[0] ?? [])
    .map((run) => run.text)
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  // A post that is only a link is named by the page it links to.
  const short = shortened(line || (first.card?.title ?? ""), 100);
  return short
    ? `${first.name ?? first.handle} on X: "${short}"`
    : `${first.name ?? first.handle} on X`;
}

/** The capture document the extension sends for an X thread. */
export function renderXCapture(thread: XPostData[], url: string): string {
  const json = JSON.stringify({ url, posts: thread }).replace(/</g, "\\u003c");
  const sections = thread
    .map((post) => {
      const answers = post.answers ? `<blockquote>${postHtml(post.answers)}</blockquote>` : "";
      const quoted = post.quoted ? `<blockquote>${postHtml(post.quoted)}</blockquote>` : "";
      return `<section data-post="${escapeHtml(post.id)}">${answers}${postHtml(post)}${quoted}</section>`;
    })
    .join("\n");
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${escapeHtml(xTitle(thread))}</title>
<meta name="library-capture" content="x-thread"><link rel="canonical" href="${escapeHtml(url)}"></head>
<body><main><article>
${sections}
</article></main>
<script type="application/json" id="library-x-thread">${json}</script>
</body></html>`;
}

function inlines(runs: XRun[]): Inline[] {
  return runs.map((run) => (run.href ? { text: run.text, href: run.href } : { text: run.text }));
}

function postBlocks(post: XPostAlone, doc?: Document, inside = false): Block[] {
  const blocks: Block[] = post.text.map((runs) => ({ type: "paragraph", content: inlines(runs) }));
  if (post.poll)
    blocks.push(
      {
        type: "list",
        ordered: false,
        items: pollLines(post.poll).map((text) => [{ type: "paragraph", content: [{ text }] }]),
      },
      { type: "paragraph", content: [{ text: pollVotes(post.poll) }] },
    );
  for (const item of post.media) {
    const { width, height } = item;
    const size = width && height ? { width, height } : {};
    blocks.push(
      item.file
        ? {
            type: "video",
            src: item.file,
            poster: item.src,
            ...(item.duration ? { duration: item.duration } : {}),
            ...(item.loop ? { loop: true } : {}),
            ...size,
          }
        : item.kind === "video"
          ? {
              type: "image",
              src: item.src,
              alt: item.alt,
              ...size,
              caption: [{ text: "Video", href: post.url || ORIGIN }],
            }
          : { type: "image", src: item.src, alt: item.alt, ...size },
    );
  }
  if (post.card)
    blocks.push({
      type: "paragraph",
      content: [{ text: post.card.title ?? post.card.url, href: post.card.url }],
    });
  if (post.article) blocks.push(...articleBlocks(post.article, doc));
  if (post.article && !post.article.html)
    blocks.push({
      type: "paragraph",
      content: inside
        ? // An Article that is quoted or answered is not read for it: a line says what it is.
          [{ text: post.article.title ?? "Article on X", href: post.url }]
        : // X gave the Article's title at most (#346): say so, with the way to read it.
          [
            {
              text: post.article.title
                ? "X gave only this Article's title, not its text. "
                : "X did not give this Article's text. ",
            },
            { text: "Read it on X", href: post.url },
          ],
    });
  return blocks;
}

/** An Article's cover and body as blocks (its title is the item's title, so it is not repeated). */
function articleBlocks(article: XArticle, doc?: Document): Block[] {
  const blocks: Block[] = [];
  if (article.cover) blocks.push({ type: "image", src: article.cover, alt: "Article cover" });
  if (!article.html) return blocks;
  const owner = doc ?? (globalThis as { document?: Document }).document;
  if (!owner) return blocks;
  // Parsed in an inert document made for it, never in a live page's: a detached element of a live
  // document still loads its pictures and so runs handlers such as `onerror` (#250).
  // A document handed in without one (linkedom, on the server) runs no handlers and is used as it
  // is; the live page's own document never is: without an inert one, the body is left out.
  const live = owner === (globalThis as { document?: Document }).document;
  const inert = owner.implementation?.createHTMLDocument?.("") ?? (live ? null : owner);
  if (!inert) return blocks;
  const root = inert.createElement("div");
  root.innerHTML = article.html;
  blocks.push(...htmlToBlocks(root, { baseUrl: ORIGIN }));
  return blocks;
}

/** Another person's post as a quote, its author first. */
function quoteBlock(post: XPostAlone, doc: Document | undefined, before = ""): Block {
  const by = `${post.name ?? post.handle}${post.handle ? ` (@${post.handle})` : ""}`;
  return {
    type: "quote",
    blocks: [
      {
        type: "paragraph",
        content: [
          ...(before ? [{ text: before }] : []),
          post.url
            ? { text: by, marks: ["bold" as const], href: post.url }
            : { text: by, marks: ["bold" as const] },
        ],
      },
      ...postBlocks(post, doc, true),
    ],
  };
}

/** What a thread that is not whole says where posts are missing (decision 1903). */
const MISSING = {
  before: "Earlier posts of this thread are not here. ",
  after: "This thread goes on. ",
  unknown: "X did not give the rest of this thread, if there is more. ",
};

function missingBlock(post: XPostData, missing: keyof typeof MISSING): Block {
  return {
    type: "paragraph",
    content: [
      { text: MISSING[missing] },
      { text: missing === "before" ? "Read them on X" : "Read the rest on X", href: post.url },
    ],
  };
}

/**
 * Canonical content for a thread: every post's text and media, quoted posts as quotes after the
 * post that quotes them, and an answered post as one before the post that answers it.
 */
export function threadBlocks(thread: XPostData[], doc?: Document): Block[] {
  const blocks: Block[] = [{ type: "heading", level: 1, content: [{ text: xTitle(thread) }] }];
  for (const post of thread) {
    if (post.missing === "before") blocks.push(missingBlock(post, "before"));
    if (post.answers) blocks.push(quoteBlock(post.answers, doc, "In reply to "));
    blocks.push(...postBlocks(post, doc));
    if (post.quoted) blocks.push(quoteBlock(post.quoted, doc));
    if (post.missing === "after" || post.missing === "unknown")
      blocks.push(missingBlock(post, post.missing));
  }
  return blocks;
}

/**
 * The links that are the author's own to share: those in the posts' text, and their cards. What
 * an Article cites in its body, and what a quoted or answered post links to, is not
 * (decision 1904).
 */
export function threadLinks(thread: XPostData[]): { url: string; text: string }[] {
  return thread.flatMap((post) => [
    ...post.text.flat().flatMap((run) => (run.href ? [{ url: run.href, text: run.text }] : [])),
    ...(post.card ? [{ url: post.card.url, text: post.card.title ?? post.card.url }] : []),
  ]);
}

function capturedThread(document: Document): XPostData[] | null {
  const script = document.querySelector("script#library-x-thread");
  if (!script) return null;
  try {
    const data = JSON.parse(script.textContent ?? "") as { posts?: unknown };
    return Array.isArray(data.posts) ? (data.posts as XPostData[]) : null;
  } catch {
    return null;
  }
}

export const xThread: SiteExtractor = {
  name: "site-x",
  version: "2",
  matches: (url) => xPost(url) !== null,
  extract(document, url) {
    const thread = capturedThread(document) ?? selectThread(readXPosts(document), url.toString());
    const first = thread[0];
    if (!first) return null;
    return {
      blocks: threadBlocks(thread, document),
      title: xTitle(thread),
      type: "tweet",
      author: first.name ? `${first.name} (@${first.handle})` : `@${first.handle}`,
      links: threadLinks(thread),
      final: true,
    };
  },
};
