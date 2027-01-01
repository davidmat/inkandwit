import {
  AI_WORKLOADS,
  type AiWorkload,
  type Failed,
  isFailed,
  type WebSearchTrial,
} from "@library/schema";
import type { Context } from "hono";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { doneAt } from "../done";
import { ModelsPage } from "../model-settings";
import { settingFromForm } from "../models";
import { need, page, statusOf, type Typed, typedIn } from "../route";

export const routes = new Hono<PortalEnv>();

const isWorkload = (name: string): name is AiWorkload =>
  (AI_WORKLOADS as readonly string[]).includes(name);

async function models(
  c: Context<PortalEnv>,
  extra: {
    /** What a workload's form was refused with, and what was typed into it. */
    refused?: { workload: string; failed: Failed; typed?: Typed };
    trial?: WebSearchTrial;
  } = {},
) {
  const settings = need(await library(c.env).models(c.var.token));
  return page(c, "Models", "models", <ModelsPage settings={settings} {...extra} />, {
    status: extra.refused ? statusOf(extra.refused.failed) : 200,
    // While every library is re-embedded, the count on the page keeps up.
    ...(settings.reembed?.running && !extra.refused && !extra.trial ? { refresh: 10 } : {}),
  });
}

routes.get("/models", (c) => models(c));

routes.post("/models/websearch/try", async (c) => {
  const form = await typedIn(c);
  const trial = need(await library(c.env).tryWebSearch(c.var.token, form.query ?? ""));
  // A search that failed is a trial too, with the provider's own words; only a query that could
  // not be sent has no provider.
  return "provider" in trial
    ? models(c, { trial })
    : models(c, { refused: { workload: "websearch", failed: trial, typed: form } });
});

routes.post("/models/embed/reembed", async (c) => {
  need(await library(c.env).restartReembed(c.var.token));
  return c.redirect(doneAt("/models", "reembed-started", { at: "embed" }), 303);
});

routes.post("/models/:workload/reset", async (c) => {
  const workload = c.req.param("workload");
  if (!isWorkload(workload)) return c.notFound();
  const done = need(await library(c.env).resetModel(c.var.token, workload));
  if (isFailed(done)) return models(c, { refused: { workload, failed: done } });
  return c.redirect(doneAt("/models", "model-reset", { at: workload }), 303);
});

routes.post("/models/:workload", async (c) => {
  const workload = c.req.param("workload");
  if (!isWorkload(workload)) return c.notFound();
  const settings = need(await library(c.env).models(c.var.token));
  const state = settings.workloads.find((w) => w.workload === workload);
  if (!state) return c.notFound();
  const typed = await typedIn(c);
  const setting = settingFromForm(
    typed,
    state.current,
    settings.catalogue,
    settings.embedDimensions,
  );
  if ("error" in setting)
    return models(c, {
      refused: { workload, failed: { error: setting.error, kind: "refused" }, typed },
    });
  const done = need(await library(c.env).setModel(c.var.token, workload, setting));
  if (isFailed(done))
    return models(c, {
      refused: {
        workload,
        failed: { ...done, error: `That could not be used: ${done.error}.` },
        typed,
      },
    });
  return c.redirect(doneAt("/models", "model-set", { at: workload }), 303);
});
