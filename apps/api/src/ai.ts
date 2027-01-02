/**
 * The API's access to models: a `Models` for one user, metered by that user's ledger, calling AI
 * Gateway through the `AI` binding. Model identifiers come from configuration only (the
 * `WORKLOADS` variable, laid under the admin's settings in D1), never from this code.
 */

import {
  applySettings,
  bindingBody,
  CALL_DEADLINE_MS,
  eventsOf,
  type Gate,
  Models,
  NO_TEXT_KEPT,
  parseWorkloadConfig,
  type Runner,
  readAsWritten,
  replyOf,
  settingOf,
  WORKLOADS,
  type Workload,
  type WorkloadConfig,
  WorkloadSetting,
  type WorkloadSettings,
  withDeadline,
} from "@library/ai";
import catalogueFile from "../config/models.json";
import { searchWeb, serviceRunner } from "./integrations/models";
import { Ledger, UpkeepLedger } from "./ledger";
import { registerOf } from "./store/database";

let cached: { text: string; config: WorkloadConfig } | null = null;

/** The defaults: the Worker's `WORKLOADS` variable. */
export function workloadConfig(env: Pick<Env, "WORKLOADS">): WorkloadConfig {
  const text = typeof env.WORKLOADS === "string" ? env.WORKLOADS : JSON.stringify(env.WORKLOADS);
  if (cached?.text !== text) cached = { text, config: parseWorkloadConfig(text) };
  return cached.config;
}

/**
 * How long an isolate keeps the admin's settings before reading them again. A change made in
 * another isolate is in use everywhere within this time.
 */
export const SETTINGS_TTL_MS = 10_000;

/**
 * An admin's setting with the prices its catalogue entry has beside the two a form asks for: what
 * the provider's cache and a long prompt cost (decision 1590). A setting stored before the
 * catalogue had them, or with the two prices typed as listed, is charged as the model is; a price
 * of the admin's own stays as typed.
 */
function atListPrice(setting: WorkloadSetting): WorkloadSetting {
  const listed = catalogueFile.models.find(
    (entry) => entry.model === setting.model && entry.kind === setting.kind,
  )?.price;
  if (listed?.input !== setting.price.input || listed.output !== setting.price.output)
    return setting;
  return { ...setting, price: { ...listed, ...setting.price } };
}

/**
 * An admin's setting of the default's own model that names no level of thinking takes the
 * default's (decision 1981): most were stored before a level could be named, and a level that
 * was measured would otherwise never reach them.
 */
function atDefaultLevel(setting: WorkloadSetting, standard: WorkloadSetting): WorkloadSetting {
  if (setting.kind !== "chat" || standard.kind !== "chat") return setting;
  if (setting.model !== standard.model || setting.effort || setting.chatEffort) return setting;
  const { effort, chatEffort } = standard;
  return { ...setting, ...(effort ? { effort } : {}), ...(chatEffort ? { chatEffort } : {}) };
}

let settingsCache: { db: D1Database; at: number; settings: WorkloadSettings } | null = null;

export interface StoredSetting {
  setting: WorkloadSetting;
  updatedBy: string;
  updatedAt: number;
}

/** The admin's settings as stored, unreadable rows left out. */
export async function storedSettings(given: D1Database): Promise<Map<Workload, StoredSetting>> {
  // The register's, wherever the caller's library is (decision 1007).
  const db = registerOf(given);
  const { results } = await db
    .prepare("SELECT workload, setting, updated_by, updated_at FROM ai_settings")
    .all<{ workload: string; setting: string; updated_by: string; updated_at: number }>();
  const stored = new Map<Workload, StoredSetting>();
  for (const row of results) {
    if (!(WORKLOADS as readonly string[]).includes(row.workload)) continue;
    let json: unknown;
    try {
      json = JSON.parse(row.setting);
    } catch {
      // One unreadable row must not stop every model call (#265).
      continue;
    }
    const parsed = WorkloadSetting.safeParse(json);
    if (parsed.success)
      stored.set(row.workload as Workload, {
        setting: parsed.data,
        updatedBy: row.updated_by,
        updatedAt: row.updated_at,
      });
  }
  return stored;
}

/** Forgets this isolate's copy of the settings, after a change. */
export function forgetSettings(): void {
  settingsCache = null;
}

/**
 * The configuration in use: the defaults with the admin's settings laid over them. `fresh`
 * reads D1 even when this isolate read it a moment ago.
 */
export async function effectiveConfig(
  env: Pick<Env, "WORKLOADS" | "DB">,
  options: { fresh?: boolean } = {},
): Promise<WorkloadConfig> {
  const base = workloadConfig(env);
  const now = Date.now();
  if (
    options.fresh ||
    !settingsCache ||
    settingsCache.db !== env.DB ||
    now - settingsCache.at > SETTINGS_TTL_MS
  ) {
    const settings: WorkloadSettings = {};
    for (const [workload, stored] of await storedSettings(env.DB))
      settings[workload] = atDefaultLevel(atListPrice(stored.setting), settingOf(base, workload));
    settingsCache = { db: env.DB, at: now, settings };
  }
  return applySettings(base, settingsCache.settings);
}

/**
 * Sends requests through the gateway named in `AI_GATEWAY_ID`, tagged with user and workload. Web
 * searches go to the gateway's Web Search API, with the provider as the "model" (`searchWeb`). A
 * model whose author is pinned to a provider (`providers` in `WORKLOADS`) may only go to that
 * provider. No model call leaves its text in the gateway's log (`NO_TEXT_KEPT`). Each ends at its
 * workload's deadline here (decision 1515): the gateway's own timeout is for the provider's first
 * byte, and says nothing when the gateway is what is silent. The answer is asked for raw, because
 * only then does a fault carry its status (`replyOf`, decision 1802).
 */
export function gatewayRunner(env: Pick<Env, "AI" | "AI_GATEWAY_ID">, userId: string): Runner {
  return (model, body, workload, route) =>
    withDeadline(`the ${workload} call`, CALL_DEADLINE_MS[workload], async (signal) => {
      if (workload === "websearch") return searchWeb(env, model, body);
      const listening = route?.listening;
      const sent = bindingBody(listening ? { ...(body as object), stream: true } : body);
      const answer = await env.AI.run(model as Parameters<Ai["run"]>[0], sent.body as never, {
        ...(sent.direct
          ? {}
          : { gateway: { id: env.AI_GATEWAY_ID, metadata: { userId, workload } } }),
        extraHeaders: {
          ...NO_TEXT_KEPT,
          ...(route?.provider ? { "cf-aig-allowed-providers": route.provider } : {}),
        },
        returnRawResponse: true,
        signal,
      });
      const events = listening ? eventsOf(answer) : null;
      return events && listening ? readAsWritten(model, events, listening) : replyOf(model, answer);
    });
}

/**
 * The one place a `Models` is made (a boundary test holds it to that): whatever runner it is
 * given, the workloads that are a service of the integrations gateway go through the service's
 * switch and record (`serviceRunner`, decision 844).
 */
export function modelsWith(
  env: Pick<Env, "DB">,
  config: WorkloadConfig,
  runner: Runner,
  gate: Gate,
): Models {
  return new Models(config, serviceRunner(env, runner), gate);
}

export async function modelsFor(
  env: Pick<Env, "AI" | "AI_GATEWAY_ID" | "WORKLOADS" | "DB">,
  userId: string,
  runner: Runner = gatewayRunner(env, userId),
): Promise<Models> {
  return modelsWith(env, await effectiveConfig(env), runner, new Ledger(env.DB, userId));
}

/** Models for work the app does by itself, for no member: booked to everyone's month alone. */
export async function modelsForUpkeep(
  env: Pick<Env, "AI" | "AI_GATEWAY_ID" | "WORKLOADS" | "DB">,
): Promise<Models> {
  const runner = gatewayRunner(env, "upkeep");
  return modelsWith(env, await effectiveConfig(env), runner, new UpkeepLedger(env.DB));
}
