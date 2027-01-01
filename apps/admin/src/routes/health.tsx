import { isFailed } from "@library/schema";
import type { Context } from "hono";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { HealthPage } from "../health";
import { need, page } from "../route";

export const routes = new Hono<PortalEnv>();

// What the keeper knows (decision 1079), and the work the queue gave up on (decision 1082).
// `/health` is this Worker's own, for the deploy's check.
const healthPage = async (c: Context<PortalEnv>, error?: string) => {
  const [health, letters] = await Promise.all([
    library(c.env).health(c.var.token).then(need),
    library(c.env).letters(c.var.token).then(need),
  ]);
  return page(
    c,
    "Health",
    "health",
    <HealthPage health={health} letters={letters} error={error} environment={c.env.ENVIRONMENT} />,
    { status: error ? 404 : isFailed(health) ? 503 : 200 },
  );
};
routes.get("/app-health", (c) => healthPage(c));

routes.post("/letters/:kind/:answer{resend|drop}", async (c) => {
  const api = library(c.env);
  const { kind, answer } = c.req.param();
  const done = need(
    answer === "resend"
      ? await api.resendLetters(c.var.token, kind)
      : await api.dropLetters(c.var.token, kind),
  );
  return isFailed(done) ? healthPage(c, done.error) : c.redirect("/app-health#letters", 303);
});
