/**
 * The admin's side of the feeds made from pages (issue #154, decision 1012). The feeds are the
 * feeds Worker's, so a change and its audit record cannot be one batch: the record is written
 * first, as asked for, so nothing changes without one, and a second one says so when the Worker did
 * not take the change (`feed.unanswered`, #765). A record names the feed by its id, and
 * holds its recipe and switch, never its page's address or name: a new name is told as `renamed`.
 */
import { BudgetRefused } from "@library/ai";
import {
  type Failed,
  type FeedPreview,
  type FeedRecipe,
  isFailed,
  type ManagedFeed,
  type ManagedFeedDetail,
} from "@library/schema";
import { readRecipe } from "@library/sources/recipe";
import { type Actor, auditRecord } from "./admin-audit";
import { modelsFor } from "./ai";
import { feedsApi, writeRecipe } from "./made-feeds";

export const NO_FEED: Failed = { error: "There is no such feed, or no longer.", kind: "missing" };
const AWAY: Failed = {
  kind: "away",
  error:
    "The feeds' own Worker does not answer. Nothing can be read or changed here until it does.",
};
const NO_RECIPE: Failed = {
  kind: "refused",
  error: "A recipe needs a selector for the entry, and each selector is at most 300 characters.",
};

/** What the feeds Worker answers, or that it does not. */
async function asked<T>(ask: () => Promise<T>): Promise<T | Failed> {
  try {
    return await ask();
  } catch (error) {
    console.warn("the feeds Worker did not answer", { error: (error as Error).name });
    return AWAY;
  }
}

/** Every feed, failing ones first. */
export const managedFeeds = (env: Env): Promise<ManagedFeed[] | Failed> =>
  asked(() => feedsApi(env).list());

/** One feed, with its recipe and what it holds. */
export const managedFeed = (env: Env, id: string): Promise<ManagedFeedDetail | Failed> =>
  asked(async () => (await feedsApi(env).feed(id)) ?? NO_FEED);

/**
 * A change, with its record before it. When the Worker then does not take it, the log cannot take
 * the record back: a second one says that the change may not have been made.
 */
async function change<T>(
  env: Env,
  actor: Actor,
  action: string,
  id: string,
  detail: { before?: unknown; after?: unknown },
  ask: () => Promise<T | null | false>,
): Promise<T | Failed> {
  await auditRecord(env.DB, actor, action, id, detail).run();
  const done = await asked(async () => (await ask()) || NO_FEED);
  if (done === AWAY || done === NO_FEED)
    await auditRecord(env.DB, actor, "feed.unanswered", id, { after: { asked: action } }).run();
  return done;
}

export async function previewFeed(
  env: Env,
  id: string,
  given: unknown,
): Promise<FeedPreview | Failed> {
  const recipe = readRecipe(given);
  if (!recipe) return NO_RECIPE;
  return asked(async () => (await feedsApi(env).preview(id, recipe)) ?? NO_FEED);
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
  const feed = await managedFeed(env, id);
  if (isFailed(feed)) return feed;
  const detail = {
    before: { recipe: feed.recipe },
    // An empty name leaves the one it has.
    after: { recipe, ...(title && title !== feed.title ? { renamed: true } : {}) },
  };
  return change(env, actor, "feed.change", id, detail, () =>
    feedsApi(env).change(id, { title, recipe }),
  );
}

/** A model's new recipe for a page that changed, and what it finds. The admin saves it or not. */
export async function repairFeed(
  env: Env,
  actor: Actor,
  id: string,
): Promise<{ recipe: FeedRecipe; preview: FeedPreview } | Failed> {
  const feed = await managedFeed(env, id);
  if (isFailed(feed)) return feed;
  const opened = await asked(async () => (await feedsApi(env).page(id)) ?? NO_FEED);
  if ("error" in opened) return opened;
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
  const feed = await managedFeed(env, id);
  if (isFailed(feed)) return feed;
  const detail = { before: { paused: feed.state === "paused" }, after: { paused } };
  return change(env, actor, "feed.pause", id, detail, () => feedsApi(env).setPaused(id, paused));
}

export async function runFeed(env: Env, actor: Actor, id: string): Promise<ManagedFeed | Failed> {
  const feed = await managedFeed(env, id);
  if (isFailed(feed)) return feed;
  return change(env, actor, "feed.run", id, {}, () => feedsApi(env).run(id));
}

export async function removeFeed(
  env: Env,
  actor: Actor,
  id: string,
): Promise<{ ok: true } | Failed> {
  const feed = await managedFeed(env, id);
  if (isFailed(feed)) return feed;
  const detail = { before: { recipe: feed.recipe } };
  return change(
    env,
    actor,
    "feed.remove",
    id,
    detail,
    async () => (await feedsApi(env).remove(id)) && { ok: true as const },
  );
}
