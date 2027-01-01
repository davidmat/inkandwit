import { type FeedRecipe, isFailed } from "@library/schema";
import type { Context } from "hono";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { FeedPage, FeedsPage, type Trial } from "../feeds";
import { need, page } from "../route";

export const routes = new Hono<PortalEnv>();

// Feeds made from pages that have none (issue #154, decision 1012).
routes.get("/feeds", async (c) =>
  page(c, "Feeds", "feeds", <FeedsPage feeds={need(await library(c.env).feeds(c.var.token))} />),
);

/** One feed's page, with what was tried on it; the list, with a word, when it is gone. */
async function feedPage(c: Context<PortalEnv>, trial?: Trial) {
  const feed = need(await library(c.env).feed(c.var.token, c.req.param("id") ?? ""));
  if (isFailed(feed))
    return page(
      c,
      "Feeds",
      "feeds",
      <>
        <p class="notice">{feed.error}</p>
        <p>
          <a href="/feeds">All feeds</a>
        </p>
      </>,
      { status: 404 },
    );
  return page(
    c,
    feed.title,
    "feeds",
    <FeedPage feed={feed} {...(trial ? { trial } : {})} />,
    trial?.error ? { status: 400 } : {},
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
    ...(isFailed(preview) ? { error: preview.error } : { preview }),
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
      ? { recipe: feed.recipe, error: repaired.error }
      : { ...repaired, repaired: true }),
  });
});

routes.post("/feeds/:id/run", async (c) => {
  const id = c.req.param("id");
  const done = need(await library(c.env).runFeed(c.var.token, id));
  return isFailed(done) ? feedPage(c) : c.redirect(`/feeds/${encodeURIComponent(id)}`, 303);
});

routes.post("/feeds/:id/pause", async (c) => {
  const id = c.req.param("id");
  const form = await c.req.parseBody();
  // Only the form's own two values change anything.
  if (form.paused === "1" || form.paused === "0") {
    const done = need(await library(c.env).setFeedPaused(c.var.token, id, form.paused === "1"));
    if (isFailed(done)) return feedPage(c);
  }
  return c.redirect(`/feeds/${encodeURIComponent(id)}`, 303);
});

routes.post("/feeds/:id/delete", async (c) => {
  const id = c.req.param("id");
  if ((await c.req.parseBody()).sure !== "1")
    return c.redirect(`/feeds/${encodeURIComponent(id)}`, 303);
  const done = need(await library(c.env).removeFeed(c.var.token, id));
  return isFailed(done) ? feedPage(c) : c.redirect("/feeds", 303);
});

routes.post("/feeds/:id", async (c) => {
  const id = c.req.param("id");
  const wanted = recipeForm(await c.req.parseBody());
  const done = need(await library(c.env).changeFeed(c.var.token, id, wanted));
  return isFailed(done)
    ? feedPage(c, { ...wanted, error: done.error })
    : c.redirect(`/feeds/${encodeURIComponent(id)}`, 303);
});
