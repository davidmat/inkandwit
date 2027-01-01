import { AI_WORKLOADS, type AiWorkload, isFailed, type WebSearchTrial } from "@library/schema";
import type { Context } from "hono";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { ModelsPage } from "../model-settings";
import { settingFromForm } from "../models";
import { need, page } from "../route";

export const routes = new Hono<PortalEnv>();

const isWorkload = (name: string): name is AiWorkload =>
  (AI_WORKLOADS as readonly string[]).includes(name);

async function models(
  c: Context<PortalEnv>,
  extra: { error?: { workload: string; message: string }; trial?: WebSearchTrial } = {},
) {
  const settings = need(await library(c.env).models(c.var.token));
  return page(c, "Models", "models", <ModelsPage settings={settings} {...extra} />, {
    status: extra.error ? 400 : 200,
    // While every library is re-embedded, the count on the page keeps up.
    ...(settings.reembed?.running && !extra.error && !extra.trial ? { refresh: 10 } : {}),
  });
}

routes.get("/models", (c) => models(c));

routes.post("/models/websearch/try", async (c) => {
  const form = await c.req.parseBody();
  const trial = need(
    await library(c.env).tryWebSearch(
      c.var.token,
      typeof form.query === "string" ? form.query : "",
    ),
  );
  // A search that failed is a trial too, with the provider's own words; only a query that could
  // not be sent has no provider.
  return "provider" in trial
    ? models(c, { trial })
    : models(c, { error: { workload: "websearch", message: trial.error } });
});

routes.post("/models/embed/reembed", async (c) => {
  need(await library(c.env).restartReembed(c.var.token));
  return c.redirect("/models#embed", 303);
});

routes.post("/models/:workload/reset", async (c) => {
  const workload = c.req.param("workload");
  if (!isWorkload(workload)) return c.notFound();
  const done = need(await library(c.env).resetModel(c.var.token, workload));
  if (isFailed(done)) return models(c, { error: { workload, message: done.error } });
  return c.redirect(`/models#${workload}`, 303);
});

routes.post("/models/:workload", async (c) => {
  const workload = c.req.param("workload");
  if (!isWorkload(workload)) return c.notFound();
  const settings = need(await library(c.env).models(c.var.token));
  const state = settings.workloads.find((w) => w.workload === workload);
  if (!state) return c.notFound();
  const setting = settingFromForm(
    await c.req.parseBody(),
    state.current,
    settings.catalogue,
    settings.embedDimensions,
  );
  if ("error" in setting) return models(c, { error: { workload, message: setting.error } });
  const done = need(await library(c.env).setModel(c.var.token, workload, setting));
  if (isFailed(done))
    return models(c, {
      error: { workload, message: `That could not be used: ${done.error}.` },
    });
  return c.redirect(`/models#${workload}`, 303);
});
