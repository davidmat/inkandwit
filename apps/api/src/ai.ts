/**
 * The API's access to models: a `Models` for one user, metered by that user's ledger, calling AI
 * Gateway through the `AI` binding. Model identifiers come from configuration only (the
 * `WORKLOADS` variable, laid under the admin page's settings in D1), never from this code.
 */
import {
  applySettings,
  Models,
  NO_TEXT_KEPT,
  parseWorkloadConfig,
  type Runner,
  WORKLOADS,
  type Workload,
  type WorkloadConfig,
  WorkloadSetting,
  type WorkloadSettings,
} from "@library/ai";
import { Ledger } from "./ledger";

let cached: { text: string; config: WorkloadConfig } | null = null;

/** The defaults: the Worker's `WORKLOADS` variable. */
export function workloadConfig(env: Pick<Env, "WORKLOADS">): WorkloadConfig {
  const text = typeof env.WORKLOADS === "string" ? env.WORKLOADS : JSON.stringify(env.WORKLOADS);
  if (cached?.text !== text) cached = { text, config: parseWorkloadConfig(text) };
  return cached.config;
}

/**
 * How long an isolate keeps the admin page's settings before reading them again. A change made in
 * another isolate is in use everywhere within this time.
 */
export const SETTINGS_TTL_MS = 10_000;

let settingsCache: { db: D1Database; at: number; settings: WorkloadSettings } | null = null;

export interface StoredSetting {
  setting: WorkloadSetting;
  updatedBy: string;
  updatedAt: number;
}

/** The admin page's settings as stored, unreadable rows left out. */
export async function storedSettings(db: D1Database): Promise<Map<Workload, StoredSetting>> {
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
 * The configuration in use: the defaults with the admin page's settings laid over them. `fresh`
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
      settings[workload] = stored.setting;
    settingsCache = { db: env.DB, at: now, settings };
  }
  return applySettings(base, settingsCache.settings);
}

/**
 * Sends requests through the gateway named in `AI_GATEWAY_ID`, tagged with user and workload. Web
 * searches go to the gateway's Web Search API, with the provider as the "model"; the provider's key
 * is the one stored in the gateway under the alias `default`, or else gateway credits pay. A model
 * whose author is pinned to a provider (`providers` in `WORKLOADS`) may only go to that provider.
 * No model call leaves its text in the gateway's log (`NO_TEXT_KEPT`). A web search has no such
 * switch in the binding: its query and results are in the gateway's log like any call's figures.
 */
export function gatewayRunner(env: Pick<Env, "AI" | "AI_GATEWAY_ID">, userId: string): Runner {
  return async (model, body, workload, route) => {
    if (workload === "websearch") {
      const { query, limit } = body as { query: string; limit?: number };
      const response = await env.AI.websearch({
        gatewayId: env.AI_GATEWAY_ID,
        provider: model,
        query,
        ...(limit ? { limit } : {}),
      });
      if (!response.ok)
        throw new Error(
          `web search failed (${response.status}): ${(await response.text()).slice(0, 300)}`,
        );
      return response.json();
    }
    return env.AI.run(model as Parameters<Ai["run"]>[0], body as never, {
      gateway: { id: env.AI_GATEWAY_ID, metadata: { userId, workload } },
      extraHeaders: {
        ...NO_TEXT_KEPT,
        ...(route?.provider ? { "cf-aig-allowed-providers": route.provider } : {}),
      },
    }) as Promise<unknown>;
  };
}

export async function modelsFor(
  env: Pick<Env, "AI" | "AI_GATEWAY_ID" | "WORKLOADS" | "DB">,
  userId: string,
  runner: Runner = gatewayRunner(env, userId),
): Promise<Models> {
  return new Models(await effectiveConfig(env), runner, new Ledger(env.DB, userId));
}
