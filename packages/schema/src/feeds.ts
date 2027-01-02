/**
 * Feeds made from pages that have none (issue #154, docs/generated-feeds.md; decision 1012): the
 * internal API of the feeds Worker, which the API Worker reaches through a Service Binding. The
 * feeds Worker knows no member: nothing here says who asked for a feed, and it is never told.
 */

/** How to read the entries of a page: a CSS selector for each part of an entry. */
export interface FeedRecipe {
  /** The element of one entry, repeated for each. */
  entry: string;
  /** In it, the link to the entry; null when the entry's element is itself the link. */
  link: string | null;
  /** In it, the title; null when the link's own text is the title. */
  title: string | null;
  /** In it, the date; null when the page shows none. */
  date: string | null;
  /** In it, a short summary; null when the page shows none. */
  summary: string | null;
}

/** An entry as a recipe reads it from a page. */
export interface FeedPageEntry {
  /** The entry's address, absolute and without its fragment: its identity from read to read. */
  url: string;
  title: string;
  /** The date the page shows; null when it shows none. */
  published: number | null;
  summary: string | null;
}

/**
 * Why a page could not be read, or gave nothing, as a kind: `robots` is the site's own wish,
 * `unreachable`, `refused` and `gone` are its answer, `no-page` is something other than a web
 * page, `empty` a recipe that finds nothing on it, `failed` a fault of the app's own, and `paused` a
 * feed the admin stopped.
 */
export const FEED_PROBLEMS = [
  "address",
  "robots",
  "unreachable",
  "refused",
  "gone",
  "no-page",
  "too-large",
  "empty",
  "recipe",
  "full",
  "failed",
  "paused",
] as const;
export type FeedProblem = (typeof FEED_PROBLEMS)[number];

/** A feed as a subscriber needs it: where it is and what is in it. */
export interface MadeFeed {
  id: string;
  /** The Atom feed's address, to subscribe to. */
  address: string;
  title: string;
  pageUrl: string;
  /** The newest entries, newest first. */
  latest: { title: string; publishedAt: number }[];
}

/**
 * What a page came to: a feed already made for it, the page to make one from, or a problem.
 * `repairs` names the page's own feed when its recipe has found nothing for days: the recipe
 * written now is for that one.
 */
export type OpenedPage =
  | { feed: MadeFeed }
  | { page: { url: string; title: string | null; html: string }; repairs?: string }
  | { problem: FeedProblem };

export const FEED_STATES = ["active", "paused", "resting"] as const;
/** `resting`: nobody has read the feed for thirty days, so its page is left alone until then. */
export type FeedState = (typeof FEED_STATES)[number];

/** A feed in the admin portal's list. */
export interface ManagedFeed {
  id: string;
  address: string;
  title: string;
  pageUrl: string;
  state: FeedState;
  createdAt: number;
  /** When the page was last read, and when it is read next. */
  lastRunAt: number | null;
  nextRunAt: number;
  /** Entries the last read found on the page. */
  lastFound: number | null;
  /** Since when every read has failed, and why the last one did. */
  failingSince: number | null;
  problem: FeedProblem | null;
  /** A feed of its own that the page names now. */
  ownFeed: string | null;
  /** When the feed was last read by anybody. */
  lastReadAt: number | null;
}

export interface ManagedFeedDetail extends ManagedFeed {
  recipe: FeedRecipe;
  /** What the feed holds, newest first. */
  entries: (FeedPageEntry & { published: number })[];
}

/** What a recipe finds on the page as it is now. */
export type FeedPreview = { entries: FeedPageEntry[] } | { problem: FeedProblem };

export interface FeedsApi {
  /** Looks a page up without reading it: its feed or a problem, null when it is to be opened. */
  known(address: string): Promise<{ feed: MadeFeed } | { problem: FeedProblem } | null>;
  /** Looks a page up, and reads it when no feed was made for it yet or its feed is broken. */
  open(address: string): Promise<OpenedPage>;
  /** Makes the feed of a page `open` read, with what the recipe found on it. */
  make(input: {
    pageUrl: string;
    title: string;
    recipe: FeedRecipe;
    entries: FeedPageEntry[];
    /** The broken feed `open` named: it gets the recipe, and keeps its address and entries. */
    repairs?: string;
  }): Promise<MadeFeed | { problem: FeedProblem }>;
  /**
   * For the API's step `made-feeds`: how many feeds that somebody reads have failed for a week,
   * and a broken one to write a new recipe for, answered once in a week each.
   */
  ailing(): Promise<{ failing: number; repair: string | null }>;

  list(): Promise<ManagedFeed[]>;
  feed(id: string): Promise<ManagedFeedDetail | null>;
  /** The page of a feed as it is now, to write a new recipe from. */
  page(id: string): Promise<OpenedPage | null>;
  preview(id: string, recipe: FeedRecipe): Promise<FeedPreview | null>;
  /** Changes the title or the recipe, and reads the page with it at once. */
  change(
    id: string,
    input: { title: string; recipe: FeedRecipe },
  ): Promise<ManagedFeedDetail | null>;
  setPaused(id: string, paused: boolean): Promise<ManagedFeed | null>;
  /** Reads the page now, whatever its schedule says. */
  run(id: string): Promise<ManagedFeed | null>;
  remove(id: string): Promise<boolean>;
  /** The bytes of this Worker's database, for the portal's Capacity. */
  size(): Promise<number>;
}
