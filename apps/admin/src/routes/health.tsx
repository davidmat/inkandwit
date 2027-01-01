import { type Failed, isFailed } from "@library/schema";
import type { Context } from "hono";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { doneAt } from "../done";
import { HealthPage } from "../health";
import { need, page, statusOf } from "../route";
import { isSure } from "../sure";

export const routes = new Hono<PortalEnv>();

// What the keeper knows (decision 1079), and the work the queue gave up on (decision 1082).
// `/health` is this Worker's own, for the deploy's check.
const healthPage = async (c: Context<PortalEnv>, refused?: Failed) => {
  const [health, letters] = await Promise.all([
    library(c.env).health(c.var.token).then(need),
    library(c.env).letters(c.var.token).then(need),
  ]);
  return page(
    c,
    "Health",
    "health",
    <HealthPage
      health={health}
      letters={letters}
      error={refused?.error}
      environment={c.env.ENVIRONMENT}
    />,
    { status: refused ? statusOf(refused) : isFailed(health) ? statusOf(health) : 200 },
  );
};
routes.get("/app-health", (c) => healthPage(c));

routes.post("/letters/:kind/:answer{resend|drop}", async (c) => {
  const api = library(c.env);
  const { kind, answer } = c.req.param();
  // What is deleted here is gone for good.
  if (answer === "drop" && !isSure(await c.req.parseBody()))
    return c.redirect("/app-health#letters", 303);
  const done = need(
    answer === "resend"
      ? await api.resendLetters(c.var.token, kind)
      : await api.dropLetters(c.var.token, kind),
  );
  if (isFailed(done)) return healthPage(c, done);
  const what = answer === "resend" ? "letters-sent" : "letters-deleted";
  return c.redirect(doneAt("/app-health", what, { at: "letters", n: done.count }), 303);
});
