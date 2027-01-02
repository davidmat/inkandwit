/**
 * A stand-in for the feeds Worker (`FeedsApi`): pages and feeds in memory, and every call made.
 * The real one is tested in apps/feeds.
 */
import type {
  FeedPageEntry,
  FeedPreview,
  FeedProblem,
  FeedRecipe,
  FeedsApi,
  MadeFeed,
  ManagedFeed,
  ManagedFeedDetail,
  OpenedPage,
} from "@library/schema";
import { runRecipe } from "@library/sources/recipe";
import { useFeeds } from "../src/made-feeds";

export class StandInFeeds implements FeedsApi {
  /** What each address holds: a page's HTML, or why it cannot be read. */
  pages: Record<string, string | { problem: FeedProblem }> = {};
  kept = new Map<string, ManagedFeedDetail>();
  calls: unknown[][] = [];

  /** A feed the next look at the ailing ones names, and how many it counts. */
  sick: { failing: number; repair: string | null } = { failing: 0, repair: null };

  async known(address: string) {
    const feed = [...this.kept.values()].find((f) => f.pageUrl === address);
    if (feed?.state === "paused") return { problem: "paused" as const };
    return feed && !feed.problem ? { feed: made(feed) } : null;
  }
  async ailing() {
    return this.sick;
  }
  async open(address: string): Promise<OpenedPage> {
    this.calls.push(["open", address]);
    const known = await this.known(address);
    if (known) return known;
    const opened = this.#read(address);
    const old = [...this.kept.values()].find((f) => f.pageUrl === address);
    return old && "page" in opened ? { ...opened, repairs: old.id } : opened;
  }
  async make(input: {
    pageUrl: string;
    title: string;
    recipe: FeedRecipe;
    entries: FeedPageEntry[];
    repairs?: string;
  }): Promise<MadeFeed> {
    this.calls.push(["make", input]);
    const old = input.repairs
      ? this.#set(input.repairs, { recipe: input.recipe, problem: null, failingSince: null })
      : null;
    if (old) return made(old);
    const id = `feed-${this.kept.size + 1}`;
    const feed: ManagedFeedDetail = {
      id,
      address: `https://feeds.test/${id}.atom`,
      title: input.title,
      pageUrl: input.pageUrl,
      state: "active",
      createdAt: 1,
      lastRunAt: null,
      nextRunAt: 2,
      lastFound: null,
      failingSince: null,
      problem: null,
      ownFeed: null,
      lastReadAt: null,
      recipe: input.recipe,
      entries: input.entries.map((e, i) => ({ ...e, published: e.published ?? 1000 - i })),
    };
    this.kept.set(id, feed);
    return made(feed);
  }
  async size(): Promise<number> {
    return 40_960;
  }
  async list(): Promise<ManagedFeed[]> {
    return [...this.kept.values()].map(({ recipe: _r, entries: _e, ...feed }) => feed);
  }
  async feed(id: string) {
    return this.kept.get(id) ?? null;
  }
  async page(id: string) {
    const feed = this.kept.get(id);
    return feed ? this.#read(feed.pageUrl) : null;
  }
  async preview(id: string, recipe: FeedRecipe): Promise<FeedPreview | null> {
    const opened = await this.page(id);
    if (!opened || "feed" in opened) return null;
    if ("problem" in opened) return opened;
    return { entries: runRecipe(opened.page.html, opened.page.url, recipe) };
  }
  async change(id: string, input: { title: string; recipe: FeedRecipe }) {
    this.calls.push(["change", id, input]);
    return this.#set(id, { recipe: input.recipe, ...(input.title ? { title: input.title } : {}) });
  }
  async setPaused(id: string, paused: boolean) {
    this.calls.push(["setPaused", id, paused]);
    return this.#set(id, { state: paused ? "paused" : "active" });
  }
  async run(id: string) {
    this.calls.push(["run", id]);
    return this.#set(id, { lastRunAt: 3 });
  }
  async remove(id: string) {
    this.calls.push(["remove", id]);
    return this.kept.delete(id);
  }

  #set(id: string, change: Partial<ManagedFeedDetail>) {
    const feed = this.kept.get(id);
    if (!feed) return null;
    const next = { ...feed, ...change };
    this.kept.set(id, next);
    return next;
  }
  #read(address: string): OpenedPage {
    const page = this.pages[address] ?? { problem: "gone" as const };
    return typeof page === "string"
      ? { page: { url: address, title: "The page's name", html: page } }
      : page;
  }
}

const made = (feed: ManagedFeedDetail): MadeFeed => ({
  id: feed.id,
  address: feed.address,
  title: feed.title,
  pageUrl: feed.pageUrl,
  latest: feed.entries.slice(0, 3).map((e) => ({ title: e.title, publishedAt: e.published })),
});

// Every test file has a stand-in with no feed and no page in it (vitest.config.ts, setupFiles).
useFeeds(new StandInFeeds());
