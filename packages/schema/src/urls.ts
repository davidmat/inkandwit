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
/**
 * The `type` of what the extension's page answers the hand-off page once it has used the code,
 * with `connected`: that page says "connected" only then (#780).
 */
export const EXTENSION_CONNECTED_MESSAGE = "ink-and-wit:extension-connected";

const YOUTUBE_HOSTS = new Set(["youtube.com", "m.youtube.com", "music.youtube.com"]);
const X_HOSTS = new Set(["x.com", "twitter.com", "mobile.twitter.com", "mobile.x.com"]);

/**
 * Sites that show somebody's post on X at X's own path, so that a pasted link has a preview
 * (#1085). The post is read from X.
 */
const X_MIRRORS = new Set([
  "fxtwitter.com",
  "vxtwitter.com",
  "fixupx.com",
  "fixvx.com",
  "nitter.net",
  "xcancel.com",
]);

function host(url: URL): string {
  return url.hostname.toLowerCase().replace(/^www\./, "");
}

/** A site's name without what only says that the page is laid out for a phone. */
function siteName(url: URL): string {
  const h = host(url);
  const wiki = /^([a-z-]+)\.m\.(wik[a-z]+\.org)$/.exec(h);
  if (wiki) return `${wiki[1]}.${wiki[2]}`;
  // What is left of `m.co.uk` is a country's ending, and no site.
  const rest = /^(?:m|mobile)\.([^.]+\..+)$/.exec(h)?.[1];
  return rest && !/^(?:com?|org|net|ac|gov|edu)\.[a-z]{2}$/.test(rest) ? rest : h;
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

/** A video on a platform whose player can be put in a page: YouTube or Vimeo. */
export interface PlatformVideo {
  platform: "youtube" | "vimeo";
  id: string;
  /** The key of an unlisted Vimeo video, without which its player shows nothing. */
  key?: string;
}

/** Players of a playlist or a channel's stream, whose names look like a video's ID. */
const NOT_VIDEOS = new Set(["videoseries", "live_stream"]);

/** The YouTube or Vimeo video an address names: the video's own page, or its embedded player. */
export function platformVideo(input: string): PlatformVideo | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (!isWeb(url)) return null;
  const h = host(url);
  // The cookieless host serves the player only; everything else is read as YouTube's own.
  if (h === "youtube-nocookie.com") url.hostname = "www.youtube.com";
  const id = youtubeVideoId(url);
  if (id) return NOT_VIDEOS.has(id) ? null : { platform: "youtube", id };
  const vimeo =
    h === "player.vimeo.com"
      ? /^\/video\/(\d+)\/?$/.exec(url.pathname)
      : h === "vimeo.com"
        ? /^\/(\d+)(?:\/([0-9a-f]+))?\/?$/.exec(url.pathname)
        : null;
  if (!vimeo?.[1]) return null;
  const key = vimeo[2] ?? url.searchParams.get("h");
  return {
    platform: "vimeo",
    id: vimeo[1],
    ...(key && /^[0-9a-f]+$/.test(key) ? { key } : {}),
  };
}

/** The canonical page of a platform's video: what a `video` block holds as its `src`. */
export function platformVideoPage({ platform, id, key }: PlatformVideo): string {
  if (platform === "youtube") return `https://www.youtube.com/watch?v=${id}`;
  return `https://vimeo.com/${id}${key ? `/${key}` : ""}`;
}

/** Seconds written as a number, or as YouTube and Vimeo write them in a link (`1h2m3s`). */
function seconds(value: string | null | undefined): number | undefined {
  const match = /^(?:(\d{1,3})h)?(?:(\d{1,4})m)?(?:(\d{1,6})s?)?$/.exec(value ?? "");
  if (!match?.[0]) return undefined;
  const total = Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
  return total > 0 ? total : undefined;
}

/** The second a platform's address starts its video at (`start=90`, `t=1m30s`, `#t=90s`), if it says one. */
export function platformVideoStart(input: string): number | undefined {
  if (!platformVideo(input)) return undefined;
  const url = new URL(input);
  const hash = new URLSearchParams(url.hash.slice(1));
  return (
    seconds(url.searchParams.get("start")) ??
    seconds(url.searchParams.get("t")) ??
    seconds(hash.get("t"))
  );
}

/** The page of the YouTube playlist a player's address plays, where it names no video of its own. */
export function youtubePlaylistPage(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (!isWeb(url) || !(YOUTUBE_HOSTS.has(host(url)) || host(url) === "youtube-nocookie.com"))
    return null;
  const list = url.searchParams.get("list");
  const plays = /^\/embed\/?(?:videoseries\/?)?$/.test(url.pathname);
  return plays && list && /^[\w-]{2,80}$/.test(list)
    ? `https://www.youtube.com/playlist?list=${list}`
    : null;
}

/**
 * The X post a URL shows, if any: its author's handle and the post's ID. X writes a post's address
 * without its author too (`/i/web/status/…`), where the handle is `i`, and an Article's with the
 * ID of the post it stands in.
 */
export function xPost(url: URL): { handle: string; id: string } | null {
  if (!isWeb(url)) return null;
  const mirror = X_MIRRORS.has(host(url));
  if (!mirror && !X_HOSTS.has(host(url))) return null;
  const [, handle, kind, id] =
    url.pathname.match(/^\/(\w{1,15})\/(status(?:es)?|web\/status|article)\/(\d+)/) ?? [];
  if (!handle || !kind || !id) return null;
  // `/i/article/…` has the Article's own number, which is no post's.
  if (kind === "web/status" ? handle !== "i" : kind === "article" && handle === "i") return null;
  return mirror && !kind.startsWith("status") ? null : { handle, id };
}

/** The Bluesky post a URL shows, if any: its author (a handle or an account's id) and its key. */
export function blueskyPost(url: URL): { author: string; key: string } | null {
  if (!isWeb(url) || host(url) !== "bsky.app") return null;
  const match = /^\/profile\/((?:did:[a-z]+:)?[\w.:-]{1,253})\/post\/(\w{1,64})\/?$/.exec(
    url.pathname,
  );
  return match?.[1] && match[2] ? { author: match[1], key: match[2] } : null;
}

/**
 * The number of the post a URL shows when its server is one of the many that share the address
 * `/@name/123` (decision 1639). The server may be any host, so this is a guess until it is asked.
 */
export function serverPost(url: URL): string | null {
  if (!isWeb(url)) return null;
  return /^\/@[\w.-]{1,64}(?:@[\w.-]{1,253})?\/(\d{1,24})\/?$/.exec(url.pathname)?.[1] ?? null;
}

/**
 * Whether an address is a server's post without asking it. Those servers number posts by
 * the time in milliseconds and 16 bits more, which has been 17 digits or longer since 2016, and
 * an article's address (`/@author/2024`) holds no such number.
 */
export function surelyServerPost(url: URL): boolean {
  return (serverPost(url)?.length ?? 0) >= 17;
}

/** First parts of github.com's own addresses, which look like an owner's name and are none. */
const GITHUB_PAGES = new Set(
  `about account apps codespaces collections contact customer-stories enterprise enterprises events
  explore features issues join login marketplace mobile new notifications organizations orgs pricing
  pulls readme resources search security sessions settings signup site solutions sponsors stars team
  topics trending users watching why-github`.split(/\s+/),
);

/** The `owner/name` of the GitHub repository whose own page an address is, if it is one. */
export function githubRepository(url: URL): string | null {
  if (!isWeb(url) || host(url) !== "github.com") return null;
  const match = /^\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.pathname);
  if (!match?.[1] || !match[2] || GITHUB_PAGES.has(match[1].toLowerCase())) return null;
  return `${match[1]}/${match[2]}`;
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
  if (githubRepository(url)) return "repo";
  return "article";
}

/** Query parameters that only track where a visitor came from. */
export const TRACKING =
  /^(utm_\w+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|ref_src|ref_url|igshid|srsltid|gad_source|gad_campaignid|gbraid|wbraid|_hsenc|_hsmi|mkt_tok|yclid|twclid|ttclid|_ga|_gl|oly_enc_id|oly_anon_id|vero_id|vero_conv)$/i;

/** Sites whose `si` says who shared the link; elsewhere it may be a part of the address. */
const SHARED_BY_SI =
  /^(?:(?:[a-z]+\.)?youtube\.com|youtu\.be|open\.spotify\.com|(?:[a-z]+\.)?soundcloud\.com)$/;

const tracks = (url: URL, name: string): boolean =>
  TRACKING.test(name) || (name.toLowerCase() === "si" && SHARED_BY_SI.test(host(url)));

/**
 * The address a page is kept and asked for under: without the parameters that only say where its
 * link was clicked, and a post on X by X's own address for it. Nothing else of it is written anew.
 */
export function savedAddress(input: string): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return input;
  }
  if (!isWeb(url)) return input;
  const post = xPost(url);
  // X opens a post under any name, and the upkeep looks a post up by this form.
  if (post && !/^\/\w+\/status\/\d/.test(url.pathname)) url.pathname = statusPath(post);
  if (post && X_MIRRORS.has(host(url))) url.host = "x.com";
  // What X puts behind a post's address says who shared it, and nothing of the post.
  if (post) url.search = "";
  const query = url.search.slice(1);
  const kept = query.split("&").filter((part) => !tracks(url, parameterName(part)));
  if (kept.length !== query.split("&").length) url.search = kept.join("&");
  // An address nothing was taken off stays as it was typed.
  return url.href === new URL(input).href ? input : url.href;
}

const statusPath = ({ handle, id }: { handle: string; id: string }) => `/${handle}/status/${id}`;

function parameterName(part: string): string {
  const name = part.split("=", 1)[0] ?? "";
  try {
    return decodeURIComponent(name.replace(/\+/g, " "));
  } catch {
    return name;
  }
}

/** What a fragment says to the page's own script: all of it but a browser's text directive. */
function fragment(url: URL): string {
  const hash = url.hash.slice(1);
  const directive = hash.indexOf(":~:");
  return directive < 0 ? hash : hash.slice(0, directive);
}

/** The page of a site that routes by its fragment (`#/notes/1`, `#!/notes/1`), if it names one. */
function route(url: URL): string {
  const named = fragment(url);
  return /^!?\/./.test(named) || /^![^/]/.test(named) ? `#${named}` : "";
}

/**
 * The key two URLs of the same page share: no place on the page, no tracking parameters, no
 * "www." or "m.", no trailing slash, sorted query. A port that is not the scheme's own stays, and
 * so does a fragment that is a route, since each is another page. A YouTube video and an X post
 * are keyed by their IDs.
 */
export function pageKey(input: string): string {
  return keyOf(input, siteName);
}

function keyOf(input: string, named: (url: URL) => string): string {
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
    .filter(([name]) => !tracks(url, name))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const query = params.length ? `?${new URLSearchParams(params).toString()}` : "";
  const path = url.pathname.length > 1 ? withoutTrailingSlashes(url.pathname) : "";
  return `${named(url)}${url.port ? `:${url.port}` : ""}${path}${query}${route(url)}`;
}

/**
 * The sites an item at the same page (`pageKey`) may be kept under, as `siteOf` writes them: all
 * of a platform's for a video or a post, and a site's addresses for phones beside its own.
 */
export function pageSites(input: string): string[] {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return [];
  }
  if (!isWeb(url)) return [];
  if (youtubeVideoId(url)) return ["youtu.be", ...YOUTUBE_HOSTS];
  if (xPost(url)) return [...X_HOSTS, ...X_MIRRORS];
  const name = siteName(url);
  const wiki = /^([a-z-]+)\.(wik[a-z]+\.org)$/.exec(name);
  return [name, `m.${name}`, `mobile.${name}`, ...(wiki ? [`${wiki[1]}.m.${wiki[2]}`] : [])];
}

/**
 * Where an item's content came from, which decides whether work on it may be shared between
 * members (decision 999, `docs/member-stores.md`). `fetched`: our own servers read a public address
 * with nobody's sign-in. `public-id`: our own servers read it by an id a site gives everybody (a
 * video, a podcast episode, a post on X). `private`: everything else, and whatever is in doubt.
 * Only the first two may ever ask shared work, to read from it or to add to it.
 */
export const ORIGINS = ["fetched", "public-id", "private"] as const;
export type Origin = (typeof ORIGINS)[number];

/** Whether work on content of this origin may be shared: asked for, or kept, for every member. */
export const mayBeShared = (origin: Origin): boolean => origin !== "private";

/** A piece of a path's part that reads as a word: a number, a word, a short acronym. */
const WORD = /^(\p{N}+|\p{Lu}?\p{Ll}+|\p{Lu}{2,5}|\p{Lo}+)$/u;

/**
 * A part of a path that reads as a made-up id and not as a name: twenty characters or more
 * (a file's extension aside) that are not all words and numbers. A document's id, a share token
 * and a UUID are such; `how-to-keep-bees-2026` and `List_of_countries_(United_Nations)` are not.
 * The part is judged whole, so a token is not excused by the dashes that happen to be in it.
 */
function opaque(segment: string): boolean {
  let part = segment;
  try {
    part = decodeURIComponent(segment);
  } catch {
    // Judged as it is written.
  }
  const core = part.replace(/\.[a-z0-9]{1,5}$/i, "");
  if (core.length < 20) return false;
  return !core
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .every((piece) => WORD.test(piece));
}

/**
 * The key a fetch of this address is shared under, or null when it is not read over https on the
 * usual port (decision 1511), or when the address looks as if it may itself be a secret: one with
 * a name or password in it, with a query string left once the tracking parameters the library
 * drops are gone, or with a made-up id in its path (an unlisted document, a link with a token). A
 * secret in a path that is short, or made of words and numbers alone, cannot be told from a page's
 * name: that much is accepted in decision 999. The key is the library's own for "already saved",
 * except that a site's address for phones stays apart here, since it can answer with another page.
 * Nothing else is taken off the address but a place on the page, which is why what is shared is
 * read at the address without one (`withoutFragment`). A fragment that can choose or unlock what
 * is shown (a route, a setting, a made-up id) makes the address private.
 */
export function sharedAddress(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  // The key names neither a scheme nor a port, so only one of each is ever shared.
  if (url.protocol !== "https:" || url.port) return null;
  if (url.username || url.password) return null;
  if (url.pathname.split("/").some(opaque)) return null;
  const key = keyOf(input, host);
  // A video or a post is named by its id, whatever stands behind it.
  if (key.startsWith("youtube:") || key.startsWith("x:")) return key;
  let named = fragment(url);
  try {
    named = decodeURIComponent(named);
  } catch {
    return null;
  }
  if (/[/!=&]/.test(named) || opaque(named)) return null;
  return key.includes("?") ? null : key;
}

/** An address as it is asked for when what is read is for everybody: without its fragment. */
export function withoutFragment(input: string): string {
  const at = input.indexOf("#");
  return at < 0 ? input : input.slice(0, at);
}

/**
 * The origin of a capture. `by` is who read it (the member's own browser or upload, or our
 * servers) and `directory` says our servers read it from a public directory by its id.
 */
export function captureOrigin(capture: {
  url: string;
  by: "client" | "server";
  directory?: boolean;
}): Origin {
  // What a member's browser showed, or a file they gave: perhaps behind their sign-in.
  if (capture.by === "client") return "private";
  if (capture.directory) return "public-id";
  const key = sharedAddress(capture.url);
  if (!key) return "private";
  return key.startsWith("youtube:") || key.startsWith("x:") ? "public-id" : "fetched";
}

/** A path without its trailing slashes, in one pass (a regex here backtracks on long runs; #252). */
export function withoutTrailingSlashes(path: string): string {
  let end = path.length;
  while (end > 0 && path[end - 1] === "/") end--;
  return path.slice(0, end);
}
