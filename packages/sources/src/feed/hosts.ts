/**
 * Where well-known sites keep their feeds (decision 1011). Rules only name addresses to try:
 * discovery reads each one, and offers only what turned out to be a feed.
 */

export interface HostFeeds {
  /** Feed addresses to try, best first. */
  feeds: string[];
  /**
   * Whether the site is one of the known ones, so trying the usual feed addresses on it
   * (`/feed`, `/rss.xml`) is of no use.
   */
  known: boolean;
  /** Why the site gives no feed, when it never does. */
  closed?: string;
}

const YOUTUBE_FEED = "https://www.youtube.com/feeds/videos.xml";
const CHANNEL_ID = "UC[\\w-]{22}";

/** The feeds an address on a known site leads to. */
export function hostFeeds(url: URL): HostFeeds {
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const path = url.pathname.split("/").filter(Boolean);
  const [first = "", second = ""] = path;

  if (isYouTube(host)) {
    const feeds: string[] = [];
    const list = url.searchParams.get("list");
    if (list && /^[\w-]+$/.test(list)) feeds.push(`${YOUTUBE_FEED}?playlist_id=${list}`);
    if (first === "channel" && new RegExp(`^${CHANNEL_ID}$`).test(second))
      feeds.push(channelFeed(second));
    if (first === "user" && second)
      feeds.push(`${YOUTUBE_FEED}?user=${encodeURIComponent(second)}`);
    return { feeds, known: true };
  }

  if (host === "github.com") {
    if (!first) return { feeds: [], known: true };
    const owner = `https://github.com/${first}`;
    if (!second) return { feeds: [`${owner}.atom`], known: true };
    const repo = `${owner}/${second.replace(/\.git$/, "")}`;
    return {
      feeds: [`${repo}/releases.atom`, `${repo}/commits.atom`, `${repo}/tags.atom`],
      known: true,
    };
  }

  if (host === "reddit.com" || host.endsWith(".reddit.com")) {
    const place = first === "u" ? "user" : first;
    const feeds =
      (place === "r" || place === "user") && second
        ? [`https://www.reddit.com/${place}/${second}/.rss`]
        : [];
    return { feeds, known: true };
  }

  // A show there is heard there alone: nothing on its page leads to its feed, where it has one.
  if (host === "open.spotify.com" || host === "podcasters.spotify.com")
    return {
      feeds: [],
      known: true,
      closed:
        "Spotify names no feed for what it plays. Try the show's own site, or its address on Apple Podcasts.",
    };

  if (host === "bsky.app") {
    const feeds = first === "profile" && second ? [`https://bsky.app/profile/${second}/rss`] : [];
    return { feeds, known: true };
  }

  if (host === "medium.com") {
    if (!first) return { feeds: [], known: true };
    const place = first === "tag" && second ? `tag/${second}` : first;
    return { feeds: [`https://medium.com/feed/${place}`], known: true };
  }
  if (host.endsWith(".medium.com")) return { feeds: [`${url.origin}/feed`], known: true };

  if (host === "substack.com") {
    const name = /^@([\w-]+)$/.exec(first)?.[1];
    return { feeds: name ? [`https://${name}.substack.com/feed`] : [], known: true };
  }
  // Its share links: the publication is in the path of one, and behind the redirect of the other.
  if (host === "open.substack.com" || host === "on.substack.com") {
    const name = first === "pub" && /^[\w-]+$/.test(second) ? second : null;
    return { feeds: name ? [`https://${name}.substack.com/feed`] : [], known: true };
  }
  if (host.endsWith(".substack.com")) return { feeds: [`${url.origin}/feed`], known: true };

  // Its front page is not given to our server, and only this feed holds every section.
  if (host === "theatlantic.com")
    return { feeds: ["https://www.theatlantic.com/feed/all/"], known: false };

  // The fediverse has no host of its own: a profile on one of its servers is `/@name`, or `/@name@its.server` when it is
  // seen from another server.
  const profile = /^@(\w[\w.-]*)(?:@([\w-]+(?:\.[\w-]+)+))?$/.exec(first);
  if (profile) {
    const server = profile[2] ? `https://${profile[2]}` : url.origin;
    return { feeds: [`${server}/@${profile[1]}.rss`], known: false };
  }
  return { feeds: [], known: false };
}

/** The feed of the channel a YouTube page belongs to, from the page (a handle's page, a video). */
export function youTubePageFeed(url: URL, page: string): string | null {
  if (!isYouTube(url.hostname.toLowerCase().replace(/^www\./, ""))) return null;
  // The page's own channel first: `channelId` alone may name any channel the page mentions.
  for (const mark of [
    `itemprop="(?:identifier|channelId)" content="(${CHANNEL_ID})"`,
    `"externalId":"(${CHANNEL_ID})"`,
    `"channelId":"(${CHANNEL_ID})"`,
  ]) {
    const id = new RegExp(mark).exec(page)?.[1];
    if (id) return channelFeed(id);
  }
  return null;
}

const isYouTube = (host: string) =>
  host === "youtube.com" || host === "m.youtube.com" || host === "youtu.be";
const channelFeed = (id: string) => `${YOUTUBE_FEED}?channel_id=${id}`;
