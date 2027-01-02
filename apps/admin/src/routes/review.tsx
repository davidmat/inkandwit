import { isFailed } from "@library/schema";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { doneAt } from "../done";
import { AppReviewPage } from "../review";
import { need, page, statusOf } from "../route";
import { isSure } from "../sure";

export const routes = new Hono<PortalEnv>();

// The way in for whoever reviews the iPhone app at Apple (decision 1252).
routes.get("/app-review", async (c) =>
  page(
    c,
    "App review",
    "app-review",
    <AppReviewPage review={need(await library(c.env).review(c.var.token))} />,
  ),
);

routes.post("/app-review", async (c) => {
  const form = await c.req.parseBody();
  const api = library(c.env);
  // Only the form's own two values do anything.
  if (form.what !== "open" && form.what !== "close") return c.redirect("/app-review", 303);
  if (form.what === "close") {
    if (!isSure(form)) return c.redirect("/app-review", 303);
    const closed = need(await api.closeReview(c.var.token));
    if (!isFailed(closed)) return c.redirect(doneAt("/app-review", "review-closed"), 303);
    const review = need(await api.review(c.var.token));
    return page(
      c,
      "App review",
      "app-review",
      <AppReviewPage review={review} error={closed.error} />,
      { status: statusOf(closed) },
    );
  }
  // Opening a way in that is open ends the password Apple was given. One that is closed has none.
  if (!isSure(form) && need(await api.review(c.var.token)).open)
    return c.redirect("/app-review", 303);
  // The password is in this one answer and in no address, and is never shown again.
  const opened = need(await api.openReview(c.var.token));
  const review = need(await api.review(c.var.token));
  return page(
    c,
    "App review",
    "app-review",
    <AppReviewPage
      review={review}
      {...(isFailed(opened) ? { error: opened.error } : { opened })}
    />,
    { status: isFailed(opened) ? statusOf(opened) : 200 },
  );
});
