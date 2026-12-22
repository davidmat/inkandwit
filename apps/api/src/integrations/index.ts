/**
 * The integrations gateway's registry and what the admin's portal reads and sets (milestone 19,
 * criterion 16; decision 844). The services are `INTEGRATIONS` in the schema package:
 *
 * - `x`: posts, threads and Articles read through the X API, kept once for everyone
 *   (`x-api.ts`), with its booking (`x-booking.ts`) and its duties: the check for deleted posts
 *   (`x-compliance.ts`), old Articles read again (`x-refresh.ts`), edited posts read again
 *   (`x-edits.ts`);
 * - `websearch`: the Librarian's search of the web (`models.ts`);
 * - `rendering`: a page opened in a browser when a plain fetch got little (`rendering.ts`);
 * - `transcripts`: a model that listens to a recording or watches a video (`models.ts`).
 *
 * What they share (the switch, the state, the figures) is `gateway.ts`. Feeds are no service
 * here: a feed is a plain fetch of a public address, with nothing to pay and no account.
 */
import {
  INTEGRATIONS,
  type Integration,
  type IntegrationCalls,
  type IntegrationFailure,
  integrationFigures,
  type PortalIntegration,
} from "@library/schema";
import type { Problem } from "../admin";
import { type Actor, auditRecord, settingsBefore } from "../admin-audit";
import { dayStart } from "../fair-use";
import { now } from "../util";
import { switchKey } from "./gateway";
import { xDailyPostLimit, xPostsToday } from "./x-api";

const DAY_MS = 86_400_000;

type Needs = Pick<Env, "DB"> & { X_API_BEARER_TOKEN?: string; X_DAILY_POST_LIMIT?: string };

/** Whether this environment has what a service needs to be called at all. */
function ready(env: Needs, id: Integration): boolean {
  // X needs the bearer token (a GitHub secret the deploy copies). The others are bindings of
  // the Worker and settings of the AI Gateway, which every environment has.
  return id === "x" ? Boolean(env.X_API_BEARER_TOKEN) : true;
}

/** Every service with its switch, state and figures, in the registry's order. */
export async function portalIntegrations(env: Needs, at = now()): Promise<PortalIntegration[]> {
  const today = dayStart(at);
  const metrics = INTEGRATIONS.flatMap((id) => Object.values(integrationFigures(id)));
  const [switches, states, days] = await env.DB.batch<Record<string, string | number | null>>([
    env.DB.prepare(
      `SELECT key, value FROM portal_settings WHERE key IN (${INTEGRATIONS.map(() => "?").join(", ")})`,
    ).bind(...INTEGRATIONS.map(switchKey)),
    env.DB.prepare(
      "SELECT id, last_ok_at, last_failed_at, last_failure, failing_since FROM integration_state",
    ),
    env.DB.prepare(
      `SELECT day, metric, value FROM stat_days WHERE day >= ? AND day <= ?
         AND metric IN (${metrics.map(() => "?").join(", ")})`,
    ).bind(today - 6 * DAY_MS, today, ...metrics),
  ]);
  const off = new Set(
    (switches?.results ?? []).filter((row) => row.value === "0").map((row) => String(row.key)),
  );
  const state = new Map((states?.results ?? []).map((row) => [String(row.id), row]));
  const sum = (metric: string, from: number) =>
    (days?.results ?? [])
      .filter((row) => row.metric === metric && Number(row.day) >= from)
      .reduce((total, row) => total + Number(row.value), 0);
  const calls = (id: Integration, from: number): IntegrationCalls => {
    const figures = integrationFigures(id);
    return {
      calls: sum(figures.calls, from),
      failed: sum(figures.failed, from),
      ms: sum(figures.ms, from),
    };
  };
  const posts = await xPostsToday(env.DB, at);
  return INTEGRATIONS.map((id) => {
    const row = state.get(id);
    const stamp = (value: unknown) => (typeof value === "number" ? value : null);
    return {
      id,
      on: !off.has(switchKey(id)),
      ready: ready(env, id),
      lastOkAt: stamp(row?.last_ok_at),
      lastFailedAt: stamp(row?.last_failed_at),
      lastFailure: (row?.last_failure ?? null) as IntegrationFailure | null,
      failingSince: stamp(row?.failing_since),
      today: calls(id, today),
      week: calls(id, today - 6 * DAY_MS),
      // X is the one service the app holds to a number of its own for a day (decision 667).
      quota: id === "x" ? { used: posts, limit: xDailyPostLimit(env) } : null,
    };
  });
}

/**
 * Turns a service on or off, with its audit record in the same batch. The record holds the
 * service's name from the registry and the switch before and after, and nothing else.
 */
export async function setIntegration(
  env: Needs,
  actor: Actor,
  id: string,
  on: boolean,
): Promise<PortalIntegration[] | Problem> {
  if (!(INTEGRATIONS as readonly string[]).includes(id))
    return { error: "no such service", status: 404 };
  const service = id as Integration;
  const at = now();
  await env.DB.batch([
    auditRecord(
      env.DB,
      actor,
      "integration.set",
      service,
      {
        beforeSql: settingsBefore({ on: { key: switchKey(service), unset: true } }),
        after: { on },
      },
      at,
    ),
    env.DB.prepare(
      `INSERT INTO portal_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).bind(switchKey(service), on ? "1" : "0", at),
  ]);
  return portalIntegrations(env, at);
}
