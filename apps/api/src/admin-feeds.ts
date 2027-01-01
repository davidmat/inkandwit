/**
 * The admin's side of the feeds made from pages (issue #154, decision 1012). The feeds are the
 * feeds Worker's, so a change and its audit record cannot be one batch: the record is written
 * first, as asked for, so nothing changes without one. A record names the feed by its id, and
 * holds its recipe and switch, never its page's address or name: a new name is told as `renamed`.
 */
import { BudgetRefused } from "@library/ai";
import type {
  Failed,
  FeedPreview,
  FeedRecipe,
  ManagedFeed,
  ManagedFeedDetail,
} from "@library/schema";
import { readRecipe } from "@library/sources/recipe";
import { type Actor, auditRecord } from "./admin-audit";
import { modelsFor } from "./ai";
import { feedsApi, writeRecipe } from "./made-feeds";

export const NO_FEED: Failed = { error: "There is no such feed, or no longer.", kind: "missing" };
const NO_RECIPE: Failed = {
  kind: "refused",
  error: "A recipe needs a selector for the entry, and each selector is at most 300 characters.",
};

export async function previewFeed(
  env: Env,
  id: string,
  given: unknown,
): Promise<FeedPreview | Failed> {
  const recipe = readRecipe(given);
  if (!recipe) return NO_RECIPE;
  return (await feedsApi(env).preview(id, recipe)) ?? NO_FEED;
}

export async function changeFeed(
  env: Env,
  actor: Actor,
  id: string,
  input: unknown,
): Promise<ManagedFeedDetail | Failed> {
  const { title: typed, recipe: given } = (input ?? {}) as { title?: unknown; recipe?: unknown };
  const title = String(typed ?? "").trim();
  const recipe = readRecipe(given);
  if (!recipe) return NO_RECIPE;
  const feeds = feedsApi(env);
  const feed = await feeds.feed(id);
  if (!feed) return NO_FEED;
  await auditRecord(env.DB, actor, "feed.change", id, {
    before: { recipe: feed.recipe },
    // An empty name leaves the one it has.
    after: { recipe, ...(title && title !== feed.title ? { renamed: true } : {}) },
  }).run();
  return (await feeds.change(id, { title, recipe })) ?? NO_FEED;
}

/** A model's new recipe for a page that changed, and what it finds. The admin saves it or not. */
export async function repairFeed(
  env: Env,
  actor: Actor,
  id: string,
): Promise<{ recipe: FeedRecipe; preview: FeedPreview } | Failed> {
  const feeds = feedsApi(env);
  const feed = await feeds.feed(id);
  if (!feed) return NO_FEED;
  const opened = await feeds.page(id);
  if (!opened) return NO_FEED;
  if (!("page" in opened))
    return "problem" in opened
      ? { recipe: feed.recipe, preview: { problem: opened.problem } }
      : NO_FEED;
  // The call costs money, so it is recorded before it is made.
  await auditRecord(env.DB, actor, "feed.repair", id).run();
  try {
    const written = await writeRecipe(await modelsFor(env, actor.id), opened.page, {
      recipe: feed.recipe,
      problem: "the page has changed since it was written",
    });
    return written
      ? { recipe: written.recipe, preview: { entries: written.entries } }
      : { error: "The model found no list of articles on this page.", kind: "refused" };
  } catch (error) {
    if (error instanceof BudgetRefused)
      return {
        error: "Your own allowance for this month is used up, and a repair is booked to it.",
        kind: "taken",
      };
    console.warn("repairing a feed failed", { feed: id, error: (error as Error).name });
    return { error: "The model did not answer. Try again later.", kind: "away" };
  }
}

export async function setFeedPaused(
  env: Env,
  actor: Actor,
  id: string,
  paused: boolean,
): Promise<ManagedFeed | Failed> {
  const feeds = feedsApi(env);
  const feed = await feeds.feed(id);
  if (!feed) return NO_FEED;
  await auditRecord(env.DB, actor, "feed.pause", id, {
    before: { paused: feed.state === "paused" },
    after: { paused },
  }).run();
  return (await feeds.setPaused(id, paused)) ?? NO_FEED;
}

export async function runFeed(env: Env, actor: Actor, id: string): Promise<ManagedFeed | Failed> {
  const feeds = feedsApi(env);
  if (!(await feeds.feed(id))) return NO_FEED;
  await auditRecord(env.DB, actor, "feed.run", id).run();
  return (await feeds.run(id)) ?? NO_FEED;
}

export async function removeFeed(
  env: Env,
  actor: Actor,
  id: string,
): Promise<{ ok: true } | Failed> {
  const feeds = feedsApi(env);
  const feed = await feeds.feed(id);
  if (!feed) return NO_FEED;
  await auditRecord(env.DB, actor, "feed.remove", id, { before: { recipe: feed.recipe } }).run();
  return (await feeds.remove(id)) ? { ok: true } : NO_FEED;
}
