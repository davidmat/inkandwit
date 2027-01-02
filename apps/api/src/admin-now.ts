/**
 * What is wrong now and what waits for the admin (decisions 1550 and 1551; docs/admin-portal.md):
 * the top of the portal's Overview, and the counts in the menu beside every page. Each part is
 * what one of the portal's pages reads for itself, as counts and the app's own names, and each is
 * asked alone: one that fails or does not answer in time is null, and the page still opens.
 */
import { monthStart } from "@library/ai";
import {
  CAPACITY_DECIDE,
  CAPACITY_LIMITS,
  CAPACITY_NEAR,
  FAILING_NAMED_MS,
  type PortalNow,
  type PortalWaiting,
  STAT_CAPACITY,
  STAT_STORES,
  type Trouble,
  WAITING,
} from "@library/schema";
import { portalStores } from "./admin-stores";
import { deadLetters } from "./again";
import { waitingDataRequests } from "./data-requests";
import { dayStart, fairUse } from "./fair-use";
import { portalIntegrations } from "./integrations";
import { waitingRequests } from "./invite-requests";
import { keeperHealth, keeperTroubles } from "./keeper";
import { openReports } from "./reports";
import { now } from "./util";

const DAY_MS = 86_400_000;
/** The longest a page of the portal waits for one part. */
const PATIENCE_MS = 3000;

/** The same for a count of the menu, which every page waits for: a number is not worth more. */
const MENU_PATIENCE_MS = 500;

/** One part, or null when it failed or took too long. */
export async function part<T>(
  what: string,
  ask: () => Promise<T>,
  patience = PATIENCE_MS,
): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("no answer in time")), patience);
  });
  try {
    return await Promise.race([ask(), late]);
  } catch (error) {
    console.error(`The portal: ${what} could not be read`, error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Troubles of the keeper's that have a line and a count of their own. */
const SAID_ELSEWHERE: readonly Trouble["what"][] = ["letters", ...WAITING];
const wrong = (troubles: Trouble[]) =>
  troubles.filter(({ what }) => !SAID_ELSEWHERE.includes(what));

/** Messages no longer tried again, which wait for the admin. */
const stuckLetters = async (db: D1Database) =>
  (await deadLetters(db)).reduce((sum, letter) => sum + letter.stuck, 0);

/** The counts of the menu. */
export async function portalWaiting(env: Env, at = now()): Promise<PortalWaiting> {
  const [requests, reports, data, troubles, stuck] = await Promise.all([
    part("requests", () => waitingRequests(env.DB), MENU_PATIENCE_MS),
    part("reports", () => openReports(env, at), MENU_PATIENCE_MS),
    part("data requests", () => waitingDataRequests(env.DB, at), MENU_PATIENCE_MS),
    part("the keeper", () => keeperTroubles(env), MENU_PATIENCE_MS),
    part("failed work", () => stuckLetters(env.DB), MENU_PATIENCE_MS),
  ]);
  return {
    requests,
    reports,
    dataRequests: data?.waiting ?? null,
    health:
      troubles === null && stuck === null ? null : wrong(troubles ?? []).length + (stuck ? 1 : 0),
  };
}

/** The platform's limits that are near, from the figures as they were last measured. */
async function nearLimits(db: D1Database, at: number): Promise<NonNullable<PortalNow["limits"]>> {
  const names = [
    STAT_CAPACITY.database,
    STAT_CAPACITY.vectors,
    "members",
    STAT_STORES.stores,
    STAT_STORES.near,
  ];
  const { results } = await db
    .prepare(
      `SELECT metric, value FROM stat_days WHERE day >= ? AND day <= ?
         AND metric IN (${names.map(() => "?").join(", ")}) ORDER BY day`,
    )
    .bind(dayStart(at) - 6 * DAY_MS, dayStart(at), ...names)
    .all<{ metric: string; value: number }>();
  const latest = Object.fromEntries(results.map((row) => [row.metric, row.value]));
  const used = (name: string) => latest[name] ?? 0;
  const limits = [
    {
      what: "database" as const,
      used: used(STAT_CAPACITY.database),
      limit: CAPACITY_LIMITS.databaseBytes,
      from: CAPACITY_DECIDE,
    },
    {
      what: "vectors" as const,
      used: used(STAT_CAPACITY.vectors),
      limit: CAPACITY_LIMITS.vectors,
      from: CAPACITY_NEAR,
    },
    {
      what: "members" as const,
      used: used("members"),
      limit: CAPACITY_LIMITS.members,
      from: CAPACITY_NEAR,
    },
  ].filter(({ used, limit, from }) => used / limit >= from);
  const stores = used(STAT_STORES.near);
  return [
    ...limits.map(({ what, used, limit }) => ({ what, used, limit })),
    ...(stores > 0
      ? [{ what: "stores" as const, used: stores, limit: used(STAT_STORES.stores) }]
      : []),
  ];
}

async function monthSpend(db: D1Database, at: number): Promise<NonNullable<PortalNow["spend"]>> {
  const [settings, month] = await Promise.all([
    fairUse(db),
    db
      .prepare("SELECT micro_eur FROM spend_months WHERE month = ?")
      .bind(monthStart(at))
      .first<{ micro_eur: number }>(),
  ]);
  return { spentEur: (month?.micro_eur ?? 0) / 1_000_000, ceilingEur: settings.ceilingEur };
}

/** What waits for an answer, for the Overview: each count, or null when it could not be read. */
export async function portalWaits(env: Env, at = now()) {
  const [requests, reports, data] = await Promise.all([
    part("requests", () => waitingRequests(env.DB)),
    part("reports", () => openReports(env, at)),
    part("data requests", () => waitingDataRequests(env.DB, at)),
  ]);
  return { waitingRequests: requests, openReports: reports, dataRequests: data };
}

/** What is wrong now, for the top of the Overview. */
export async function portalNow(env: Env, admin: string, at = now()): Promise<PortalNow> {
  const [keeper, services, spend, letters, stores, limits] = await Promise.all([
    part("the keeper", () => keeperHealth(env)),
    part("the integrations", () => portalIntegrations(env, at)),
    part("the month's spending", () => monthSpend(env.DB, at)),
    part("failed work", () => stuckLetters(env.DB)),
    part("the stores", () => portalStores(env.DB, admin)),
    part("the capacity", () => nearLimits(env.DB, at)),
  ]);
  const troubles = keeper && !("error" in keeper) ? keeper.troubles : null;
  return {
    troubles: troubles && wrong(troubles),
    lookedAt: troubles ? at : null,
    failing:
      services?.flatMap(({ id, on, ready, failingSince }) =>
        on && ready && failingSince !== null && at - failingSince >= FAILING_NAMED_MS
          ? [{ id, since: failingSince }]
          : [],
      ) ?? null,
    spend,
    letters,
    failedMoves: stores?.failed.reduce((sum, { libraries }) => sum + libraries, 0) ?? null,
    limits,
  };
}
