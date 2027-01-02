/**
 * Posts of Bluesky and Mastodon (the integrations gateway, decision 1639). Both give a public post
 * to anybody, without a key: Bluesky through its public service, and every Mastodon server (or one
 * that speaks as Mastodon does) through its own API. Their pages are an app's shell, so the post
 * is asked for with the rest of its author's thread and written as a page of its own, which the
 * extractor reads (`site-posts`). The one place either is called; it only ever reads.
 */
import { postTitle, xSize, xVideoHtml } from "@library/extractor/server";
import { blueskyPost, serverPost, surelyServerPost } from "@library/schema";
import { FetchError, publicFetch, readTextCapped } from "@library/schema/fetch";
import { SAVE_IT_YOURSELF, StageSkipped, TryLater } from "../reasons";
import { retryAfter, troubledMessage } from "../what-came";
import { failureOfStatus, integrationOn, recordCall } from "./gateway";

/** Bluesky's public service, the host its documentation names for reads without an account. */
export const BLUESKY = "https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread";
const TIMEOUT_MS = 15_000;
const MAX_BYTES = 8 * 1024 * 1024;
/** A long thread is asked for in parts, at most this many; a longer one says that it may go on. */
const MAX_ASKS = 10;
/** Levels of replies in one part of a Bluesky thread: each level brings everybody's replies. */
const DEPTH = 10;

/** What Bluesky does not show says in the item's failure. */
export const BLUESKY_GONE = `Bluesky does not show this post: it was deleted, or its account is gone. If you can open it yourself: ${SAVE_IT_YOURSELF.replace(/^S/, "s")}`;
/** An account can ask that its posts are shown to nobody who is not signed in. */
export const BLUESKY_MEMBERS_ONLY = `This account shows its posts only to people who are signed in to Bluesky. ${SAVE_IT_YOURSELF}`;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface PostsOptions {
  fetch?: Fetch | undefined;
  /** The last try of the save: what fails for a moment is read as a page then. */
  last?: boolean;
  /** The client sent its own page, which stands in for a post the service does not show. */
  sent?: boolean;
}

/** A thread ready to be written: who, where, when, and each post's own markup. */
interface Thread {
  name: string;
  handle: string;
  place: string;
  url: string;
  published: string | null;
  language: string | null;
  /** The first post's words, for the title. */
  text: string;
  posts: string[];
  /** The last post's address, when the thread may be longer than what was read. */
  goesOn: string | null;
}

/**
 * The page of a post and its author's thread; null when the address is no post of either, the
 * service is switched off, or it does not answer for this address. The caller then reads the
 * address as a page, as before.
 */
export async function postsCapture(
  db: D1Database,
  address: string,
  {
    fetch: fetchImpl = (input, init) => fetch(input, init),
    last = false,
    sent = false,
  }: PostsOptions = {},
): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  const bluesky = blueskyPost(url);
  const number = bluesky ? null : serverPost(url);
  if (!bluesky && !number) return null;
  if (!(await integrationOn(db, "posts"))) return null;
  try {
    const thread = bluesky
      ? await blueskyThread(
          (query) => ask(db, `${BLUESKY}?${query}`, fetchImpl, { counted: true, waits: true }),
          bluesky,
        )
      : await serverThread(
          (path) =>
            ask(db, `https://${url.host}/api/v1/statuses/${path}`, fetchImpl, {
              counted: false,
              waits: surelyServerPost(url),
            }),
          number as string,
        );
    return thread && page(thread, address);
  } catch (error) {
    if (error instanceof StageSkipped && sent) return null;
    if (error instanceof TryLater && last) return null;
    throw error;
  }
}

/** What a service answered: its JSON, or the status it refused with. */
type Answer = { ok: true; body: unknown } | { ok: false; status: number };

/**
 * One question, on the service's record. `counted` says its failures are the service's: one
 * Mastodon server of thousands that is down says nothing about the others. `waits` says that a
 * service which is busy is asked again later: a host that may be no such server is read as a page.
 */
async function ask(
  db: D1Database,
  address: string,
  fetchImpl: Fetch,
  { counted, waits }: { counted: boolean; waits: boolean },
): Promise<Answer> {
  const started = Date.now();
  const record = (failure: Parameters<typeof recordCall>[3]) =>
    recordCall(db, "posts", Date.now() - started, counted ? failure : null);
  let response: Response;
  try {
    ({ response } = await publicFetch(address, {
      headers: { Accept: "application/json" },
      timeoutMs: TIMEOUT_MS,
      fetch: fetchImpl as typeof fetch,
    }));
  } catch {
    await record("unreachable");
    if (counted) throw new TryLater("Bluesky did not answer. It is tried again by itself.");
    return { ok: false, status: 0 };
  }
  const { status } = response;
  const passes = status === 429 || status >= 500;
  // A post that is not there is an answer, not a failure of the service.
  await record(status === 400 || status === 404 ? null : failureOfStatus(status));
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (passes && waits) throw new TryLater(troubledMessage(address), retryAfter(response));
    return { ok: false, status };
  }
  try {
    return { ok: true, body: JSON.parse(await readTextCapped(response, MAX_BYTES)) };
  } catch (error) {
    // Not JSON: a page at that address, so no such server. Too large: asked again for less.
    return { ok: false, status: error instanceof FetchError && error.failure === "size" ? 413 : 0 };
  }
}

// Mastodon: https://docs.joinmastodon.org/methods/statuses/, read on 01/01/2027.

interface Status {
  id: string;
  url: string | null;
  created_at: string;
  account: { id: string; acct: string; username: string; display_name: string; url: string };
  content: string;
  spoiler_text?: string;
  language?: string | null;
  in_reply_to_id?: string | null;
  in_reply_to_account_id?: string | null;
  media_attachments?: Attachment[];
  poll?: { options?: { title?: string }[] } | null;
  reblog?: Status | null;
  quote?: { state?: string; quoted_status?: Status | null } | null;
}

interface Attachment {
  type: string;
  url: string | null;
  preview_url?: string | null;
  description?: string | null;
  meta?: { original?: { width?: number; height?: number; duration?: number } } | null;
}

/** Whether what a server answered is a post, as far as this file reads it. */
function isStatus(value: unknown): value is Status {
  const status = value as Partial<Status> | null;
  return (
    typeof status?.id === "string" &&
    typeof status.content === "string" &&
    typeof status.created_at === "string" &&
    typeof status.account?.id === "string" &&
    typeof status.account.username === "string"
  );
}

/** A Mastodon post with what its author wrote before and after it in the same thread. */
async function serverThread(
  get: (path: string) => Promise<Answer>,
  id: string,
): Promise<Thread | null> {
  const answer = await get(id);
  if (!answer.ok || !isStatus(answer.body)) return null;
  const asked =
    answer.body.reblog && isStatus(answer.body.reblog) ? answer.body.reblog : answer.body;
  const thread = [asked];
  const author = asked.account.id;
  // A server gives 40 posts above and 60 below to somebody without an account, so an end of what
  // is known is asked again until nothing of the author's is added there.
  const known = new Map<string, Status>();
  const context = async (of: string): Promise<boolean> => {
    const found = await get(`${of}/context`);
    if (!found.ok) return false;
    const { ancestors, descendants } = (found.body ?? {}) as Record<string, unknown>;
    for (const list of [ancestors, descendants])
      for (const status of Array.isArray(list) ? list : [])
        if (isStatus(status) && status.account.id === author) known.set(status.id, status);
    return true;
  };
  /** Puts the author's known posts at both ends, and says how many went to the last one. */
  const grow = (): number => {
    for (;;) {
      const first = thread[0] as Status;
      const above = first.in_reply_to_id ? known.get(first.in_reply_to_id) : undefined;
      if (!above || thread.includes(above)) break;
      thread.unshift(above);
    }
    for (let added = 0; ; added++) {
      const end = (thread.at(-1) as Status).id;
      const below = [...known.values()]
        .filter((status) => status.in_reply_to_id === end && !thread.includes(status))
        .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0];
      if (!below) return added;
      thread.push(below);
    }
  };
  let whole = await context(asked.id);
  let added = grow();
  let asks = 1;
  for (; whole && added && asks < MAX_ASKS; asks++) {
    whole = await context((thread.at(-1) as Status).id);
    added = grow();
  }
  // The server did not answer, or there was more at every ask.
  const more = !whole || added > 0;
  for (asks = 1; asks < MAX_ASKS; asks++) {
    const first = thread[0] as Status;
    if (!first.in_reply_to_id || first.in_reply_to_account_id !== author) break;
    await context(first.id);
    grow();
    if (thread[0] === first) break;
  }
  const first = thread[0] as Status;
  const where = web(first.url) ?? "";
  return {
    ...byline(first),
    place: where ? new URL(where).hostname : "Mastodon",
    url: where,
    published: first.created_at,
    language: first.language ?? null,
    text: plain(first.content),
    posts: thread.map(statusHtml),
    goesOn: more ? (thread.at(-1) as Status).url : null,
  };
}

function byline({ account }: Status): { name: string; handle: string } {
  // A server leaves its own name off its own members.
  const server = web(account.url);
  const handle =
    account.acct?.includes("@") || !server
      ? (account.acct ?? account.username)
      : `${account.username}@${new URL(server).hostname}`;
  return { name: account.display_name?.trim() || account.username, handle };
}

/** One post's markup: its words as the server gives them, which the extractor cleans. */
function statusHtml(status: Status): string {
  const quoted =
    status.quote?.state === "accepted" && isStatus(status.quote.quoted_status)
      ? status.quote.quoted_status
      : null;
  const content = quoted ? withoutQuoteLine(status.content) : status.content;
  const warning = status.spoiler_text?.trim();
  const options = (status.poll?.options ?? []).map((option) => option.title ?? "").filter(Boolean);
  return [
    warning ? `<p><strong>${escapeHtml(warning)}</strong></p>` : "",
    `<div>${content}</div>`,
    options.length
      ? `<ul>${options.map((option) => `<li>${escapeHtml(option)}</li>`).join("")}</ul>`
      : "",
    ...(status.media_attachments ?? []).map((item) => attachmentHtml(item)),
    quoted
      ? quoteHtml(byline(quoted), web(quoted.url), statusHtml({ ...quoted, quote: null }))
      : "",
  ].join("");
}

/** A post without the line its server adds for apps that cannot show what it quotes. */
function withoutQuoteLine(content: string): string {
  const from = content.indexOf('<p class="quote-inline">');
  const to = from < 0 ? -1 : content.indexOf("</p>", from);
  return to < 0 ? content : content.slice(0, from) + content.slice(to + 4);
}

function attachmentHtml({ type, url, preview_url, description, meta }: Attachment): string {
  const file = web(url);
  const still = web(preview_url);
  const { width, height, duration } = meta?.original ?? {};
  const size = { ...(width ? { width } : {}), ...(height ? { height } : {}) };
  if (!file) return "";
  if (type === "image") return pictureHtml(file, description, size);
  if (type === "audio") return `<audio controls src="${escapeHtml(file)}"></audio>`;
  if (type !== "video" && type !== "gifv") return "";
  return `<figure>${xVideoHtml({
    file,
    src: still ?? "",
    ...size,
    ...(duration ? { duration: Math.round(duration) } : {}),
    ...(type === "gifv" ? { loop: true } : {}),
  })}</figure>`;
}

// Bluesky: the lexicons app.bsky.feed.getPostThread and app.bsky.feed.defs, read on 01/01/2027.

interface Actor {
  did: string;
  handle: string;
  displayName?: string;
  labels?: { val?: string }[];
}
interface BskyRecord {
  text?: string;
  createdAt?: string;
  langs?: string[];
  facets?: {
    index?: { byteStart?: number; byteEnd?: number };
    features?: { $type?: string; uri?: string }[];
  }[];
}
interface BskyPost {
  uri: string;
  author: Actor;
  record: BskyRecord;
  embed?: Embed;
}
interface BskyNode {
  post?: BskyPost;
  parent?: BskyNode;
  replies?: BskyNode[];
}
interface Embed {
  $type?: string;
  images?: BskyPicture[];
  items?: BskyPicture[];
  playlist?: string;
  thumbnail?: string;
  alt?: string;
  aspectRatio?: Size;
  external?: { uri?: string; title?: string };
  media?: Embed;
  record?: { record?: QuotedRecord } & QuotedRecord;
}
interface QuotedRecord {
  uri?: string;
  author?: Actor;
  value?: BskyRecord;
  embeds?: Embed[];
}
interface BskyPicture {
  fullsize?: string;
  alt?: string;
  aspectRatio?: Size;
}
interface Size {
  width?: number;
  height?: number;
}

const asks = (actor: Actor | undefined) =>
  actor?.labels?.some((label) => label.val === "!no-unauthenticated") ?? false;

/** Whether what Bluesky answered is a post it shows, and not a deleted or a hidden one. */
function isShown(node: BskyNode | undefined): node is BskyNode & { post: BskyPost } {
  return typeof node?.post?.uri === "string" && typeof node.post.author?.did === "string";
}

/** A Bluesky post with what its author wrote before and after it in the same thread. */
async function blueskyThread(
  get: (query: string) => Promise<Answer>,
  { author, key }: { author: string; key: string },
): Promise<Thread | null> {
  /** Whether the last part read came without its replies, which were too many. */
  let alone = false;
  const read = async (uri: string): Promise<BskyNode | "gone" | null> => {
    for (const depth of [DEPTH, 0]) {
      const answer = await get(
        `uri=${encodeURIComponent(uri)}&depth=${depth}&parentHeight=${depth ? 100 : 0}`,
      );
      alone = depth === 0;
      if (answer.ok) return (answer.body as { thread?: BskyNode } | null)?.thread ?? null;
      if (answer.status === 400 || answer.status === 404) return "gone";
      // So many replies that they are too much to read: the post by itself.
      if (answer.status !== 413) return null;
    }
    return null;
  };
  const start = await read(`at://${author}/app.bsky.feed.post/${key}`);
  if (!start) return null;
  if (start === "gone" || !isShown(start)) throw new StageSkipped(BLUESKY_GONE);
  const { did } = start.post.author;
  if (asks(start.post.author)) throw new StageSkipped(BLUESKY_MEMBERS_ONLY);
  const thread = [start.post];
  for (let node = start.parent; isShown(node) && node.post.author.did === did; node = node.parent)
    thread.unshift(node.post);
  let goesOn: string | null = null;
  let node: BskyNode = start;
  for (let asked = 1; ; ) {
    const next: BskyPost | undefined = down(node, did, thread);
    // The end of what this part holds may not be the thread's.
    if (!next) {
      if (alone) goesOn = postAddress(thread.at(-1) as BskyPost);
      break;
    }
    const part = asked < MAX_ASKS ? await read(next.uri) : null;
    if (!part || part === "gone") {
      goesOn = postAddress(next);
      break;
    }
    asked++;
    node = part;
  }
  const first = thread[0] as BskyPost;
  return {
    name: first.author.displayName?.trim() || first.author.handle,
    handle: first.author.handle,
    place: "Bluesky",
    url: postAddress(first),
    published: first.record.createdAt ?? null,
    language: first.record.langs?.[0] ?? null,
    text: first.record.text ?? "",
    posts: thread.map((post) => bskyHtml(post.record, post.embed, postAddress(post))),
    goesOn,
  };
}

/**
 * Adds the author's replies to their own post, as far down as this part goes, and answers the
 * last one when the part ended there, so that the thread may go on below it.
 */
function down(from: BskyNode, did: string, thread: BskyPost[]): BskyPost | undefined {
  let node = from;
  for (let level = 0; ; level++) {
    const next = (node.replies ?? [])
      .filter(isShown)
      .filter(({ post }) => post.author.did === did)
      .sort((a, b) => time(a.post) - time(b.post))[0];
    if (!next) return level >= DEPTH ? node.post : undefined;
    thread.push(next.post);
    node = next;
  }
}

const time = (post: BskyPost) => Date.parse(post.record.createdAt ?? "") || 0;

/** A post's page, from its record's address (`at://<account>/app.bsky.feed.post/<key>`). */
function postAddress({ uri, author }: { uri: string; author: Actor }): string {
  const handle = author.handle === "handle.invalid" ? author.did : author.handle;
  return `https://bsky.app/profile/${handle}/post/${uri.split("/").at(-1)}`;
}

function bskyHtml(record: BskyRecord, embed: Embed | undefined, address: string): string {
  return `${richText(record)}${embed ? embedHtml(embed, address) : ""}`;
}

/** A post's words with its links: their places are counted in bytes of UTF-8. */
function richText({ text = "", facets = [] }: BskyRecord): string {
  const bytes = new TextEncoder().encode(text);
  const slice = (from: number, to: number) =>
    escapeHtml(new TextDecoder().decode(bytes.slice(from, to)));
  let html = "";
  let at = 0;
  const links = facets
    .map(({ index, features }) => ({
      from: index?.byteStart ?? -1,
      to: index?.byteEnd ?? -1,
      // A name or a subject leads to a list on Bluesky: it stays as its words.
      href: web(features?.find((one) => one.$type === "app.bsky.richtext.facet#link")?.uri),
    }))
    .sort((a, b) => a.from - b.from);
  for (const { from, to, href } of links) {
    if (!href || from < at || to <= from || to > bytes.length) continue;
    html += `${slice(at, from)}<a href="${escapeHtml(href)}">${slice(from, to)}</a>`;
    at = to;
  }
  html += slice(at, bytes.length);
  return html
    .split(/\n[ \t]*\n+/)
    .filter((part) => part.trim())
    .map((part) => `<p>${part.trim().replace(/\n/g, "<br>")}</p>`)
    .join("");
}

function embedHtml(embed: Embed, address: string): string {
  const parts: string[] = [];
  for (const { fullsize, alt, aspectRatio } of [...(embed.images ?? []), ...(embed.items ?? [])]) {
    const src = web(fullsize);
    if (src) parts.push(pictureHtml(src, alt, aspectRatio));
  }
  // Bluesky plays a video as a stream, which few browsers play by themselves: its still picture
  // and the way to it, as for a video on X without a file.
  const still = embed.playlist ? web(embed.thumbnail) : null;
  if (still)
    parts.push(
      pictureHtml(
        still,
        embed.alt,
        embed.aspectRatio,
        `<a href="${escapeHtml(address)}">Video</a>`,
      ),
    );
  const link = web(embed.external?.uri);
  if (link)
    parts.push(
      `<p><a href="${escapeHtml(link)}">${escapeHtml(embed.external?.title?.trim() || link)}</a></p>`,
    );
  if (embed.media) parts.push(embedHtml(embed.media, address));
  // A quoted post by itself, or beside pictures, where it is one level further in.
  const quoted = embed.record?.record ?? embed.record;
  if (quoted?.author && quoted.value && quoted.uri && !asks(quoted.author)) {
    const { uri, author, value, embeds = [] } = quoted;
    const where = postAddress({ uri, author });
    const inner = embeds.map(({ record: _, ...one }) => embedHtml(one, where)).join("");
    parts.push(
      quoteHtml(
        { name: author.displayName?.trim() || author.handle, handle: author.handle },
        uri.includes("/app.bsky.feed.post/") ? where : null,
        `${richText(value)}${inner}`,
      ),
    );
  }
  return parts.join("");
}

// What both are written with.

function pictureHtml(src: string, alt?: string | null, size: Size = {}, caption = ""): string {
  return `<figure><img src="${escapeHtml(src)}" alt="${escapeHtml(alt?.trim() ?? "")}"${xSize(size)}>${
    caption ? `<figcaption>${caption}</figcaption>` : ""
  }</figure>`;
}

function quoteHtml(
  { name, handle }: { name: string; handle: string },
  url: string | null,
  inner: string,
): string {
  const by = `<strong>${escapeHtml(`${name} (@${handle})`)}</strong>`;
  return `<blockquote><p>${url ? `<a href="${escapeHtml(url)}">${by}</a>` : by}</p>${inner}</blockquote>`;
}

/** The thread as a page, which `site-posts` reads. */
function page(thread: Thread, address: string): string {
  const author = `${thread.name} (@${thread.handle})`;
  const meta = (name: string, content: string | null) =>
    content ? `<meta name="${name}" content="${escapeHtml(content)}">` : "";
  const goesOn = web(thread.goesOn);
  return [
    `<!doctype html>\n<html${thread.language ? ` lang="${escapeHtml(thread.language)}"` : ""}>`,
    `<head><meta charset="utf-8"><title>${escapeHtml(postTitle(thread.name, thread.place, thread.text))}</title>`,
    meta("library-capture", "posts"),
    meta("author", author),
    meta("article:published_time", thread.published),
    `<link rel="canonical" href="${escapeHtml(thread.url || address)}"></head>`,
    `<body><header>${escapeHtml(author)}</header><main>`,
    ...thread.posts.map((post) => `<section>${post}</section>`),
    goesOn ? `<p>The thread may go on: <a href="${escapeHtml(goesOn)}">read the rest</a>.</p>` : "",
    "</main></body></html>",
  ].join("\n");
}

/** An address on the web, or null for anything else a service could name. */
function web(address: string | null | undefined): string | null {
  return address && /^https?:\/\//i.test(address) && URL.canParse(address) ? address : null;
}

/** The first words of a server's markup, for a title. */
function plain(html: string): string {
  return html
    .slice(0, 4000)
    .replace(/<br\s*\/?>|<\/p>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:#39|apos);/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
