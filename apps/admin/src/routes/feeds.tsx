import { type Failed, type FeedRecipe, isFailed } from "@library/schema";
import type { Context } from "hono";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { doneAt } from "../done";
import { FeedPage, FeedsMissing, FeedsPage, type Trial } from "../feeds";
import { need, page, statusOf } from "../route";
import { isSure } from "../sure";

export const routes = new Hono<PortalEnv>();

// Feeds made from pages that have none (issue #154, decision 1012).
routes.get("/feeds", async (c) => {
  const feeds = need(await library(c.env).feeds(c.var.token));
  // The page an admin opens when feeds are broken does not break with them (#765).
  return isFailed(feeds)
    ? page(c, "Feeds", "feeds", <FeedsMissing failed={feeds} list />, { status: statusOf(feeds) })
    : page(c, "Feeds", "feeds", <FeedsPage feeds={feeds} />);
});

const feedAt = (id: string) => `/feeds/${encodeURIComponent(id)}`;

/** One feed's page, with what was tried on it or why a press changed nothing. */
async function feedPage(c: Context<PortalEnv>, trial?: Trial, refused?: Failed) {
  const feed = need(await library(c.env).feed(c.var.token, c.req.param("id") ?? ""));
  if (isFailed(feed))
    return page(c, "Feeds", "feeds", <FeedsMissing failed={feed} list={false} />, {
      status: statusOf(feed),
    });
  const failed = refused ?? trial?.refused;
  return page(
    c,
    feed.title,
    "feeds",
    <FeedPage feed={feed} {...(trial ? { trial } : {})} {...(refused ? { refused } : {})} />,
    failed ? { status: statusOf(failed) } : {},
  );
}

/** The recipe form's values. An empty field is a part the page does not have. */
function recipeForm(form: Record<string, unknown>): { title: string; recipe: FeedRecipe } {
  const field = (name: string) => (typeof form[name] === "string" ? form[name].trim() : "");
  return {
    title: field("title"),
    recipe: {
      entry: field("entry"),
      link: field("link") || null,
      title: field("title-selector") || null,
      date: field("date") || null,
      summary: field("summary") || null,
    },
  };
}

routes.get("/feeds/:id", (c) => feedPage(c));

routes.post("/feeds/:id/preview", async (c) => {
  const tried = recipeForm(await c.req.parseBody());
  const preview = need(
    await library(c.env).previewFeed(c.var.token, c.req.param("id"), tried.recipe),
  );
  return feedPage(c, {
    ...tried,
    ...(isFailed(preview) ? { refused: preview } : { preview }),
  });
});

routes.post("/feeds/:id/repair", async (c) => {
  const id = c.req.param("id");
  const feed = need(await library(c.env).feed(c.var.token, id));
  if (isFailed(feed)) return feedPage(c);
  const repaired = need(await library(c.env).repairFeed(c.var.token, id));
  return feedPage(c, {
    title: feed.title,
    ...(isFailed(repaired)
      ? { recipe: feed.recipe, refused: repaired }
      : { ...repaired, repaired: true }),
  });
});

routes.post("/feeds/:id/run", async (c) => {
  const id = c.req.param("id");
  const done = need(await library(c.env).runFeed(c.var.token, id));
  return isFailed(done)
    ? feedPage(c, undefined, done)
    : c.redirect(doneAt(feedAt(id), "feed-read"), 303);
});

routes.post("/feeds/:id/pause", async (c) => {
  const id = c.req.param("id");
  const form = await c.req.parseBody();
  // Only the form's own two values change anything.
  if (form.paused !== "1" && form.paused !== "0") return c.redirect(feedAt(id), 303);
  const paused = form.paused === "1";
  const done = need(await library(c.env).setFeedPaused(c.var.token, id, paused));
  if (isFailed(done)) return feedPage(c, undefined, done);
  return c.redirect(doneAt(feedAt(id), paused ? "feed-paused" : "feed-resumed"), 303);
});

routes.post("/feeds/:id/delete", async (c) => {
  const id = c.req.param("id");
  if (!isSure(await c.req.parseBody())) return c.redirect(feedAt(id), 303);
  const done = need(await library(c.env).removeFeed(c.var.token, id));
  return isFailed(done)
    ? feedPage(c, undefined, done)
    : c.redirect(doneAt("/feeds", "feed-deleted"), 303);
});

routes.post("/feeds/:id", async (c) => {
  const id = c.req.param("id");
  const wanted = recipeForm(await c.req.parseBody());
  const done = need(await library(c.env).changeFeed(c.var.token, id, wanted));
  return isFailed(done)
    ? feedPage(c, { ...wanted, refused: done })
    : c.redirect(doneAt(feedAt(id), "feed-saved"), 303);
});
