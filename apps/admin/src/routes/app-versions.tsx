import { isFailed } from "@library/schema";
import { Hono } from "hono";
import { AppVersionsPage } from "../app-versions";
import { library, type PortalEnv } from "../auth";
import { doneAt } from "../done";
import { need, page, statusOf, typedIn } from "../route";
import { isSure, NOT_SURE } from "../sure";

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
  const form = await typedIn(c);
  const api = library(c.env);
  const oldest = (form.oldest ?? "").trim();
  // Serving every version shuts nobody out, so it asks for no tick.
  const set =
    oldest && !isSure(form)
      ? ({ error: NOT_SURE, kind: "refused" } as const)
      : need(await api.setOldestApp(c.var.token, oldest));
  if (!isFailed(set)) return c.redirect(doneAt("/iphone-app", "oldest-set"), 303);
  const versions = need(await api.appVersions(c.var.token));
  return page(
    c,
    "iPhone app",
    "iphone-app",
    <AppVersionsPage app={versions} error={set.error} typed={form} />,
    {
      status: statusOf(set),
    },
  );
});
