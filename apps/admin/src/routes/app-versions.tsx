import { isFailed } from "@library/schema";
import { Hono } from "hono";
import { AppVersionsPage } from "../app-versions";
import { library, type PortalEnv } from "../auth";
import { need, page } from "../route";

export const routes = new Hono<PortalEnv>();

// The versions of the iPhone app in use, and the oldest one served (decision 1391).
routes.get("/iphone-app", async (c) =>
  page(
    c,
    "iPhone app",
    "iphone-app",
    <AppVersionsPage app={need(await library(c.env).appVersions(c.var.token))} />,
  ),
);

routes.post("/iphone-app", async (c) => {
  const form = await c.req.parseBody();
  const api = library(c.env);
  const set = need(await api.setOldestApp(c.var.token, String(form.oldest ?? "")));
  if (!isFailed(set)) return c.redirect("/iphone-app", 303);
  const versions = need(await api.appVersions(c.var.token));
  return page(c, "iPhone app", "iphone-app", <AppVersionsPage app={versions} error={set.error} />, {
    status: 400,
  });
});
