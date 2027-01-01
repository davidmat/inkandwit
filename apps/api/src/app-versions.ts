/**
 * The versions of the iPhone app (decisions 1391 and 1392; docs/apple-app.md). Each request of the
 * app says which version it is, so a field is taken out of an answer only once no version in use
 * reads it, and a version that is too old is told so instead of failing on what it cannot read.
 */
import {
  APP_FIGURES,
  type AppOldest,
  AppOldestInput,
  type PortalAppVersions,
} from "@library/schema";
import type { Context, MiddlewareHandler } from "hono";
import { type Actor, auditRecord } from "./admin-audit";
import { type AppEnv, bearer, sessionClient } from "./auth";
import { dayStart } from "./fair-use";
import { now, sha256Hex } from "./util";

const OLDEST_KEY = "app_oldest_ios";
/** The header an app names itself with: `ios 1.0 (12)`. */
export const APP_HEADER = "Ink-App";
/** 426: the app, and nothing else, answers this with its page for an update. */
export const TOO_OLD = "This version of Ink & Wit is too old. Update the app to go on.";

const DAY_MS = 86_400_000;
const DAYS_SHOWN = 30;

/** The version in the header, as `1.0 (12)`. Null for anything that is not one. */
export function appVersion(header: string | undefined): string | null {
  return header?.match(/^ios (\d{1,4}(?:\.\d{1,4}){0,2} \(\d{1,9}\))$/)?.[1] ?? null;
}

const parts = (version: string) => {
  const [numbers = "", build] = version.split(" ");
  const [major = 0, minor = 0, patch = 0] = numbers.split(".").map(Number);
  return [major, minor, patch, build === undefined ? 0 : Number(build.slice(1, -1))];
};

/** Whether a version comes before another. Without a build, every build of a version counts. */
export function isOlder(version: string, oldest: string): boolean {
  const [a, b] = [parts(version), parts(oldest)];
  const first = a.findIndex((part, index) => part !== b[index]);
  return first >= 0 && (a[first] ?? 0) < (b[first] ?? 0);
}

/** How long one instance goes by the setting it read. */
const OLDEST_KEPT_MS = 30_000;
let known: { oldest: string | null; until: number } | null = null;
export const forgetOldest = () => {
  known = null;
};

async function oldestServed(db: D1Database): Promise<string | null> {
  const row = await db
    .prepare("SELECT value FROM portal_settings WHERE key = ?")
    .bind(OLDEST_KEY)
    .first<{ value: string }>();
  const stored = AppOldestInput.safeParse(row?.value ?? "");
  // What cannot be read shuts nobody out.
  return stored.success ? stored.data : null;
}

/** What signing out needs: an app that is too old can still end its session. */
const isSigningOut = (c: Context) =>
  c.req.method === "DELETE" && /^\/(app\/sessions|push\/devices\/[^/]+)$/.test(c.req.path);

/**
 * Refuses an app that is older than the oldest version served. One that does not say its version
 * is never refused: it was made before the app knew this answer, and would drop a change for it.
 */
export const servedVersion: MiddlewareHandler<AppEnv> = async (c, next) => {
  const version = appVersion(c.req.header(APP_HEADER));
  // A member's store is asked after this was settled.
  if (!version || c.env.MEMBER !== undefined || isSigningOut(c)) return next();
  const at = now();
  if (!known || known.until <= at) {
    const oldest = await oldestServed(c.env.DB).catch((error) => {
      console.error("The oldest version of the app served", error);
      return null;
    });
    known = { oldest, until: at + OLDEST_KEPT_MS };
  }
  if (known.oldest && isOlder(version, known.oldest)) return c.json({ error: TOO_OLD }, 426);
  return next();
};

/** Sessions this instance counted, and the day. */
const counted = new Map<string, number>();
const COUNTED_KEPT = 1000;

/**
 * Counts the version a session uses, once a day: one more member on that version, unless another
 * session of theirs was counted with it that day. A session counts with the first version it has
 * in a day, so that no session can make more than one figure of it.
 */
export async function countVersion(
  db: D1Database,
  userId: string,
  token: string,
  version: string | null,
  at = now(),
): Promise<void> {
  const day = dayStart(at);
  const hash = await sha256Hex(token);
  if (counted.get(hash) === day) return;
  const name = version ?? APP_FIGURES.unnamed;
  // The count is made before the mark, in one batch: two requests at once count once.
  await db.batch([
    db
      .prepare(
        `INSERT INTO stat_days (day, metric, value)
         SELECT ?1, CASE WHEN EXISTS (SELECT 1 FROM stat_days d WHERE d.day = ?1 AND d.metric = ?2)
                      OR (SELECT COUNT(*) FROM stat_days d
                          WHERE d.day = ?1 AND d.metric LIKE ?6) < ?7
                    THEN ?2 ELSE ?8 END, 1
         WHERE EXISTS (SELECT 1 FROM sessions s WHERE s.token_hash = ?3 AND s.user_id = ?4
                         AND s.client = 'app' AND s.app_day IS NOT ?1)
           AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = ?4 AND s.client = 'app'
                             AND s.app_day = ?1 AND s.app_version = ?5)
         ON CONFLICT (day, metric) DO UPDATE SET value = value + 1`,
      )
      .bind(
        day,
        `${APP_FIGURES.prefix}${name}`,
        hash,
        userId,
        name,
        `${APP_FIGURES.prefix}%`,
        APP_FIGURES.most,
        `${APP_FIGURES.prefix}${APP_FIGURES.other}`,
      ),
    db
      .prepare(
        `UPDATE sessions SET app_version = ?, app_day = ?
         WHERE token_hash = ? AND user_id = ? AND client = 'app' AND app_day IS NOT ?`,
      )
      .bind(name, day, hash, userId, day),
  ]);
  if (counted.size >= COUNTED_KEPT) counted.clear();
  counted.set(hash, day);
}

/** Counts in the background: an answer never waits for a figure, nor fails for one. */
export const versionsInUse: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = bearer(c.req.header("Authorization"));
  if (token && c.env.MEMBER === undefined && sessionClient(token) === "app")
    c.executionCtx.waitUntil(
      countVersion(c.env.DB, c.var.userId, token, appVersion(c.req.header(APP_HEADER))).catch(
        (error) => console.error("The versions of the app in use", error),
      ),
    );
  return next();
};

/** The portal's page: the oldest version served, and those used in the last thirty days. */
export async function portalAppVersions(db: D1Database, at = now()): Promise<PortalAppVersions> {
  const [oldest, { results }] = await Promise.all([
    oldestServed(db),
    db
      .prepare(
        `SELECT metric, MAX(day) AS day, MAX(value) AS most FROM stat_days
         WHERE day > ?1 AND day <= ?2 AND metric LIKE ?3 GROUP BY metric ORDER BY day DESC, metric DESC LIMIT 100`,
      )
      .bind(dayStart(at) - DAYS_SHOWN * DAY_MS, at, `${APP_FIGURES.prefix}%`)
      .all<{ metric: string; day: number; most: number }>(),
  ]);
  return {
    oldest,
    versions: results.map(({ metric, day, most }) => ({
      version: metric.slice(APP_FIGURES.prefix.length),
      lastDay: day,
      most,
    })),
  };
}

/** Sets the oldest version served, or serves every one again, with its audit record. */
export async function setOldestApp(
  db: D1Database,
  actor: Actor,
  input: unknown,
): Promise<AppOldest | { error: string; status: 400 }> {
  const oldest = AppOldestInput.safeParse(input);
  if (!oldest.success)
    return { error: "Write a version as 1.2, or with its build as 1.2 (34).", status: 400 };
  const at = now();
  if (oldest.data !== null) {
    // A slip of a figure would tell every installed app that it is too old (#762).
    const used = (await portalAppVersions(db, at)).versions
      .map(({ version }) => version)
      .filter((version) => appVersion(`ios ${version}`) !== null);
    const newest = used.reduce<string | null>(
      (best, version) => (best === null || isOlder(best, version) ? version : best),
      null,
    );
    if (newest === null)
      return {
        error: "No version of the app was used in the last 30 days, so none can be too old yet.",
        status: 400,
      };
    if (isOlder(newest, oldest.data))
      return {
        error: `The newest version in use is ${newest}. A newer one would shut everybody out.`,
        status: 400,
      };
  }
  await db.batch([
    auditRecord(
      db,
      actor,
      "app.oldest",
      null,
      {
        beforeSql: {
          sql: "json_object('oldest', (SELECT value FROM portal_settings WHERE key = ?))",
          binds: [OLDEST_KEY],
        },
        after: { oldest: oldest.data },
      },
      at,
    ),
    oldest.data === null
      ? db.prepare("DELETE FROM portal_settings WHERE key = ?").bind(OLDEST_KEY)
      : db
          .prepare(
            `INSERT INTO portal_settings (key, value, updated_at) VALUES (?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
          )
          .bind(OLDEST_KEY, oldest.data, at),
  ]);
  forgetOldest();
  return { oldest: oldest.data };
}
