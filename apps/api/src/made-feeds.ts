/**
 * Making a feed of a page that has none (issue #154, decision 1012). The feeds Worker reads the
 * page, keeps the feed and serves it; here a model writes the page's recipe, once, booked to the
 * member who asked, and the recipe is tried on the page before anything is made. The feeds Worker
 * is never told who asked, and no log names the page.
 */
import {
  BudgetRefused,
  type Models,
  parseJsonReply,
  RECIPE_MAX_TOKENS,
  type RecipeTrouble,
  recipeMessages,
} from "@library/ai";
import type {
  FeedPageEntry,
  FeedProblem,
  FeedRecipe,
  FeedsApi,
  MadeFeed,
  OpenedPage,
  SourceDiscovery,
} from "@library/schema";
import { pageKey } from "@library/schema/urls";
import { connectorFor, type Discovered, readFields } from "@library/sources";
import { MIN_PAGE_ENTRIES, pageOutline, readRecipe, runRecipe } from "@library/sources/recipe";
import { modelsFor, modelsForUpkeep } from "./ai";
import { dayStart, restingNow } from "./fair-use";
import { Periodicals } from "./periodicals";
import { registerOf } from "./store/database";
import { now } from "./util";

let stand: FeedsApi | null = null;
/** Tests answer for the feeds Worker. */
export function useFeeds(api: FeedsApi | null) {
  stand = api;
}
/** The feeds Worker, through its Service Binding. */
export function feedsApi(env: Pick<Env, "FEEDS">): FeedsApi {
  return stand ?? (env.FEEDS as unknown as FeedsApi);
}

/** What a member is told; the admin portal has words of its own. */
const PROBLEMS: Record<FeedProblem, string> = {
  address: "This is not an address on the public web.",
  robots: "The site asks not to be read by apps, so no feed can be made of it.",
  unreachable: "The site did not answer. Try again later.",
  refused: "The site refused to show this page.",
  gone: "There is no page at this address.",
  "no-page": "There is no web page at this address.",
  "too-large": "The page is too large to make a feed of.",
  empty:
    "No list of articles was found on this page. Try the page where the site lists its articles.",
  recipe:
    "No list of articles was found on this page. Try the page where the site lists its articles.",
  full: "No more feeds can be made now.",
  failed: "The feed could not be made just now. Try again later.",
  paused: "The feed of this page is stopped, so it cannot be followed now.",
};
const MADE_ENOUGH = "You have made as many feeds as one day allows. Make this one tomorrow.";
/**
 * Recipes written for one member in a day. The feeds Worker keeps a number of feeds for
 * everybody and is never told who asked, so what keeps one member from using it up is here.
 */
export const DAY_RECIPES = 20;

/**
 * Whether the member may have one more recipe written, from the calls the ledger booked. Asked
 * before the call, so the few a minute allows (`MAKING_CHECKS`) can pass together at most.
 */
async function withinDailyRecipes(register: D1Database, userId: string): Promise<boolean> {
  const count = await register
    .prepare(
      "SELECT COUNT(*) AS n FROM usage WHERE user_id = ? AND workload = 'recipe' AND created_at >= ?",
    )
    .bind(userId, dayStart(now()))
    .first<number>("n");
  return (count ?? 0) < DAY_RECIPES;
}

export interface Written {
  recipe: FeedRecipe;
  entries: FeedPageEntry[];
}

/**
 * Has a model write a page's recipe and tries it on the page: a second time, told what went wrong,
 * when the first one finds nothing. Null when neither finds a list. Throws what the model throws.
 */
export async function writeRecipe(
  models: Models,
  page: { url: string; html: string },
  before?: RecipeTrouble,
): Promise<Written | null> {
  const outline = pageOutline(page.html);
  let trouble = before;
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await models.chat(
      "recipe",
      recipeMessages(page.url, outline, trouble),
      "standard",
      { maxTokens: RECIPE_MAX_TOKENS, whole: true },
    );
    let given: unknown = null;
    let problem = "the reply was not a recipe";
    try {
      given = parseJsonReply(reply);
      // The model's own "there is no list here" is an answer, and not asked again.
      if ((given as { entry?: unknown } | null)?.entry === null) return null;
      const recipe = readRecipe(given);
      if (recipe) {
        const entries = runRecipe(page.html, page.url, recipe);
        if (entries.length >= MIN_PAGE_ENTRIES) return { recipe, entries };
        problem = `it found ${entries.length === 1 ? "one entry" : "no entries with a link and a title"}`;
      }
    } catch (error) {
      problem = (error as Error).message;
    }
    trouble = { recipe: given, problem };
  }
  return null;
}

/**
 * The step `made-feeds` (#1167): has a model write a new recipe for one feed whose page was laid
 * out anew, and counts the feeds that have failed for a week, which the keeper tells the admin.
 * The feeds Worker names each broken feed once in a week and a few in a day, so this is safe to
 * run twice. The call is the app's own upkeep, booked to no member. The recipe is saved only when
 * it finds a piece the feed already holds: anything else may be another list of the same page,
 * and is left to the admin.
 */
export async function tendFeeds(env: Env): Promise<Record<string, number>> {
  const feeds = feedsApi(env);
  const { failing, repair } = await feeds.ailing();
  if (!repair) return { failing };
  const feed = await feeds.feed(repair);
  const opened = feed && (await feeds.page(repair));
  if (!feed || !opened || !("page" in opened)) return { failing, unmended: 1 };
  try {
    const written = await writeRecipe(await modelsForUpkeep(env), opened.page, {
      recipe: feed.recipe,
      problem: "the page has changed since it was written",
    });
    const held = new Set(feed.entries.map((entry) => pageKey(entry.url)));
    if (!written?.entries.some((entry) => held.has(pageKey(entry.url))))
      return { failing, unmended: 1 };
    await feeds.change(repair, { title: "", recipe: written.recipe });
    return { failing, mended: 1 };
  } catch (error) {
    // At the month's ceiling the app's own work waits; the feed is named again in a week.
    if (error instanceof BudgetRefused) return { failing, unmended: 1 };
    throw error;
  }
}

/** `POST /sources/make`: the source made of a page, in the shape a look for sources answers. */
export async function makeSource(
  env: Env,
  userId: string,
  kind: string,
  values: Record<string, string>,
): Promise<SourceDiscovery | { error: string; status: 422 | 429 }> {
  const connector = connectorFor(kind);
  if (!connector?.makes)
    return { error: "nothing can be made for this kind of source", status: 422 };
  const fields = readFields(connector, values);
  if (typeof fields === "string") return { error: fields, status: 422 };
  const none = (problem: string): SourceDiscovery => ({ sources: [], problem });

  let made: MadeFeed;
  try {
    const feeds = feedsApi(env);
    const page = connector.makes.page(fields);
    // Before the page is read: a member past the day's number has the site asked for nothing.
    let opened: OpenedPage | null = await feeds.known(page);
    if (!opened) {
      if (!(await withinDailyRecipes(registerOf(env.DB), userId))) return none(MADE_ENOUGH);
      opened = await feeds.open(page);
    }
    if ("problem" in opened) return none(PROBLEMS[opened.problem]);
    if ("feed" in opened) made = opened.feed;
    else {
      const written = await writeRecipe(await modelsFor(env, userId), opened.page);
      if (!written) return none(PROBLEMS.empty);
      const answer = await feeds.make({
        pageUrl: opened.page.url,
        title: opened.page.title ?? new URL(opened.page.url).hostname,
        ...written,
        ...(opened.repairs ? { repairs: opened.repairs } : {}),
      });
      if ("problem" in answer) return none(PROBLEMS[answer.problem]);
      made = answer;
    }
  } catch (error) {
    if (error instanceof BudgetRefused) return { error: restingNow(), status: 429 };
    // The kind of error only: its words can hold the page's address.
    console.warn("making a feed failed", { error: (error as Error).name });
    return none(PROBLEMS.failed);
  }
  const found: Discovered = {
    settings: connector.makes.settings(made.address),
    title: made.title,
    detail: `Made from ${new URL(made.pageUrl).hostname.replace(/^www\./, "")}`,
    latest: made.latest,
    self: false,
  };
  return {
    sources: await new Periodicals(env.DB, userId).withSubscriptions(connector, [found]),
    problem: null,
  };
}
