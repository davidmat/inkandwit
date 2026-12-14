/**
 * URL rules shared by the API and every client: the item type a URL implies at save time, and the
 * key that says two URLs are the same page (the extension uses it to find a page's item).
 */
import type { ItemType } from "./library";

/**
 * The `type` of the message the API's sign-in hand-off page posts to the extension's page, with
 * the one-time `code` (decision 507).
 */
export const EXTENSION_SIGN_IN_MESSAGE = "ink-and-wit:extension-sign-in";

const YOUTUBE_HOSTS = new Set(["youtube.com", "m.youtube.com", "music.youtube.com"]);
const X_HOSTS = new Set(["x.com", "twitter.com", "mobile.twitter.com", "mobile.x.com"]);

function host(url: URL): string {
  return url.hostname.toLowerCase().replace(/^www\./, "");
}

function isWeb(url: URL): boolean {
  return url.protocol === "http:" || url.protocol === "https:";
}

/** A YouTube video ID: letters, digits, `-` and `_` only, so it is safe in a URL path (#250). */
const VIDEO_ID = /^[\w-]{6,20}$/;

/** The YouTube video a URL plays, if any. */
export function youtubeVideoId(url: URL): string | null {
  if (!isWeb(url)) return null;
  const h = host(url);
  const id =
    h === "youtu.be"
      ? url.pathname.slice(1).split("/")[0]
      : !YOUTUBE_HOSTS.has(h)
        ? null
        : url.pathname === "/watch"
          ? url.searchParams.get("v")
          : url.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]+)/)?.[1];
  return id && VIDEO_ID.test(id) ? id : null;
}

/** The X post a URL shows, if any: its author's handle and the post's ID. */
export function xPost(url: URL): { handle: string; id: string } | null {
  if (!isWeb(url) || !X_HOSTS.has(host(url))) return null;
  const match = url.pathname.match(/^\/(\w{1,15})\/status(?:es)?\/(\d+)/);
  return match?.[1] && match[2] ? { handle: match[1], id: match[2] } : null;
}

const FILE_TYPES: Record<string, ItemType> = {
  pdf: "pdf",
  epub: "epub",
  mp3: "audio",
  m4a: "audio",
  aac: "audio",
  ogg: "audio",
  oga: "audio",
  opus: "audio",
  wav: "audio",
  flac: "audio",
  mp4: "video",
  m4v: "video",
  webm: "video",
  mov: "video",
};

/** The item type a file name or a URL's path implies by its extension, if any. */
export function itemTypeForFileName(name: string): ItemType | null {
  const extension = name.toLowerCase().match(/\.([a-z0-9]{2,5})$/)?.[1];
  return (extension && FILE_TYPES[extension]) || null;
}

/** The item type a saved URL implies. Everything else starts as an article. */
export function itemTypeForUrl(input: string): ItemType {
  const url = new URL(input);
  if (youtubeVideoId(url)) return "video";
  const file = itemTypeForFileName(url.pathname);
  if (file) return file;
  if (xPost(url)) return "tweet";
  if (host(url) === "github.com" && /^\/[\w.-]+\/[\w.-]+\/?$/.test(url.pathname)) return "repo";
  return "article";
}

/** Query parameters that only track where a visitor came from. */
const TRACKING = /^(utm_\w+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|ref_src|ref_url|igshid|si)$/i;

/**
 * The key two URLs of the same page share: no fragment, no tracking parameters, no "www.", no
 * trailing slash, sorted query. A YouTube video and an X post are keyed by their IDs.
 */
export function pageKey(input: string): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return input;
  }
  const video = youtubeVideoId(url);
  if (video) return `youtube:${video}`;
  const post = xPost(url);
  if (post) return `x:${post.id}`;
  const params = [...url.searchParams.entries()]
    .filter(([name]) => !TRACKING.test(name))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const query = params.length ? `?${new URLSearchParams(params).toString()}` : "";
  const path = url.pathname.length > 1 ? withoutTrailingSlashes(url.pathname) : "";
  return `${host(url)}${path}${query}`;
}

/** A path without its trailing slashes, in one pass (a regex here backtracks on long runs; #252). */
function withoutTrailingSlashes(path: string): string {
  let end = path.length;
  while (end > 0 && path[end - 1] === "/") end--;
  return path.slice(0, end);
}
