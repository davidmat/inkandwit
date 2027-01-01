/**
 * The feeds Worker's internal API (`FeedsApi` in `@library/schema`): a named entrypoint, reachable
 * only through the API Worker's Service Binding. The API has checked who asks and what they may;
 * nothing about them comes here.
 */
import { WorkerEntrypoint } from "cloudflare:workers";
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
import { pageTitle, readRecipe } from "@library/sources/recipe";
import { PageError, pageAddress, readPage } from "./page";
import { cook, runFeed } from "./run";
import {
  detail,
  type FeedRow,
  feedById,
  feedOfPage,
  insertFeed,
  isFull,
  keepEntries,
  made,
  managed,
  recipeOf,
  removeFeed,
} from "./store";

const MAX_TITLE = 200;

export class FeedsService extends WorkerEntrypoint<Env> implements FeedsApi {
  async open(address: string): Promise<OpenedPage> {
    const asked = pageAddress(address);
    if (!asked) return { problem: "address" };
    const known = await feedOfPage(this.env.DB, asked);
    if (known) return { feed: await made(this.env.DB, known, this.env.FEEDS_ORIGIN) };
    const page = await this.#read(asked);
    if ("problem" in page) return page;
    const moved = page.url === asked ? null : await feedOfPage(this.env.DB, page.url);
    if (moved) return { feed: await made(this.env.DB, moved, this.env.FEEDS_ORIGIN) };
    // Said here, before the API pays a model for a recipe that could not be kept.
    if (await isFull(this.env.DB)) return { problem: "full" };
    return { page };
  }

  async make(input: {
    pageUrl: string;
    title: string;
    recipe: FeedRecipe;
    entries: FeedPageEntry[];
  }): Promise<MadeFeed | { problem: FeedProblem }> {
    const pageUrl = pageAddress(input.pageUrl);
    const recipe = readRecipe(input.recipe);
    if (!pageUrl) return { problem: "address" };
    if (!recipe) return { problem: "recipe" };
    const at = Date.now();
    const title = input.title.trim().slice(0, MAX_TITLE) || new URL(pageUrl).hostname;
    const row = await insertFeed(this.env.DB, { pageUrl, title, recipe }, at);
    if (!row) return { problem: "full" };
    // A feed somebody made in the meantime keeps its own recipe and entries.
    if (row.created_at === at) await keepEntries(this.env.DB, row.id, input.entries, at);
    return made(this.env.DB, row, this.env.FEEDS_ORIGIN);
  }

  async size(): Promise<number> {
    return (await this.env.DB.prepare("SELECT 1").run()).meta.size_after;
  }

  async list(): Promise<ManagedFeed[]> {
    const { results } = await this.env.DB.prepare(
      "SELECT * FROM feeds ORDER BY failing_since IS NULL, title COLLATE NOCASE, id",
    ).all<FeedRow>();
    const at = Date.now();
    return results.map((row) => managed(row, this.env.FEEDS_ORIGIN, at));
  }

  async feed(id: string): Promise<ManagedFeedDetail | null> {
    const row = await feedById(this.env.DB, id);
    return row && detail(this.env.DB, row, this.env.FEEDS_ORIGIN, Date.now());
  }

  async page(id: string): Promise<OpenedPage | null> {
    const row = await feedById(this.env.DB, id);
    if (!row) return null;
    const page = await this.#read(row.page_url);
    return "problem" in page ? page : { page };
  }

  async preview(id: string, given: FeedRecipe): Promise<FeedPreview | null> {
    const row = await feedById(this.env.DB, id);
    if (!row) return null;
    const recipe = readRecipe(given);
    if (!recipe) return { problem: "recipe" };
    const page = await this.#read(row.page_url);
    if ("problem" in page) return page;
    try {
      return { entries: cook(page.html, page.url, recipe) };
    } catch (error) {
      if (error instanceof PageError) return { problem: error.problem };
      throw error;
    }
  }

  async change(
    id: string,
    input: { title: string; recipe: FeedRecipe },
  ): Promise<ManagedFeedDetail | null> {
    const row = await feedById(this.env.DB, id);
    const recipe = readRecipe(input.recipe);
    if (!row || !recipe) return null;
    const title = input.title.trim().slice(0, MAX_TITLE) || row.title;
    await this.env.DB.prepare("UPDATE feeds SET title = ?, recipe = ?, changed_at = ? WHERE id = ?")
      .bind(title, JSON.stringify(recipe), Date.now(), id)
      .run();
    // Read again only for a new recipe: a new name asks nothing of the site.
    if (JSON.stringify(recipe) !== JSON.stringify(recipeOf(row))) await this.run(id);
    return this.feed(id);
  }

  async setPaused(id: string, paused: boolean): Promise<ManagedFeed | null> {
    await this.env.DB.prepare("UPDATE feeds SET paused = ? WHERE id = ?")
      .bind(paused ? 1 : 0, id)
      .run();
    return this.#managed(id);
  }

  async run(id: string): Promise<ManagedFeed | null> {
    const row = await feedById(this.env.DB, id);
    if (row) await runFeed(this.env.DB, row, Date.now(), true);
    return this.#managed(id);
  }

  remove(id: string): Promise<boolean> {
    return removeFeed(this.env.DB, id);
  }

  async #managed(id: string): Promise<ManagedFeed | null> {
    const row = await feedById(this.env.DB, id);
    return row && managed(row, this.env.FEEDS_ORIGIN, Date.now());
  }

  async #read(
    address: string,
  ): Promise<{ url: string; title: string | null; html: string } | { problem: FeedProblem }> {
    try {
      const page = await readPage(this.env.DB, address, null, Date.now());
      if (page === "unchanged") return { problem: "unreachable" };
      return { url: page.url, title: pageTitle(page.html), html: page.html };
    } catch (error) {
      if (error instanceof PageError) return { problem: error.problem };
      throw error;
    }
  }
}
