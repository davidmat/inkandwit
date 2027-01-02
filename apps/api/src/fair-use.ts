/**
 * Fair use (milestone 19, criteria 13 and 14; decisions 767 and 840). The owner pays for every
 * model call and every post read from X, so the admin sets what each member may use: a monthly
 * allowance per member, a ceiling for everyone together, and limits for a day. This file holds
 * the settings, the level an account is at, and the one thing a member is told about it.
 *
 * - Below 80% of the allowance everything runs. From 80% the Librarian's own initiatives wait,
 *   from 100% work on request waits too, and from 200% so does the enrichment of new saves
 *   (`budgetLevel` in `@library/ai`). At the ceiling every account behaves as at 100%.
 * - Saving, reading and search by keyword never ask here.
 * - What a member keeps in files has a limit of its own (`storageGb`, decision 870), which is
 *   held where a large file comes in (`storage.ts`).
 * - A member is shown no amount, no share and no setting: only that the Librarian is resting,
 *   and until when (`librarianRest`). The admin sees the figures in the portal.
 */

import { type BudgetLevel, budgetLevel, monthStart, nextMonthStart, worse } from "@library/ai";
import {
  ALLOWANCE_MAX_EUR,
  FAIR_USE_DEFAULTS,
  FAIR_USE_PAGE,
  FairUse,
  type FairUseMember,
  type LibrarianRest,
  type PortalFairUse,
  STORAGE_MAX_GB,
} from "@library/schema";
import { type Actor, auditRecord, settingsBefore } from "./admin-audit";
import { registerOf } from "./store/database";
import { newId, now } from "./util";

const KEYS: Record<keyof FairUse, string> = {
  newMemberAllowanceEur: "new_member_allowance_eur",
  ceilingEur: "spend_ceiling_eur",
  dailySaves: "daily_saves",
  dailyXPosts: "daily_x_posts",
  storageGb: "storage_gb",
};
const NAMES = Object.keys(KEYS) as (keyof FairUse)[];

const MICRO = 1_000_000;
/** Euros as the ledger counts them. */
export const microEur = (eur: number) => Math.round(eur * MICRO);

/**
 * The allowance a new account starts with, in the ledger's units, as part of the statement that
 * makes the account: the admin's setting, or the default while none is stored.
 */
export const NEW_MEMBER_ALLOWANCE_SQL = `CAST(ROUND(COALESCE(
  (SELECT CAST(value AS REAL) FROM portal_settings WHERE key = '${KEYS.newMemberAllowanceEur}'),
  ${FAIR_USE_DEFAULTS.newMemberAllowanceEur}) * ${MICRO}) AS INTEGER)`;

/** One stored setting, or its default when none is stored or what is stored is no number. */
const setting = (name: keyof FairUse, stored: string | null | undefined): number => {
  const value = stored === null || stored === undefined ? Number.NaN : Number(stored);
  return Number.isFinite(value) && value >= 0 ? value : FAIR_USE_DEFAULTS[name];
};

/** The key the month's ceiling is stored under, and a stored ceiling in the ledger's units. */
export const CEILING_KEY = KEYS.ceilingEur;
export const ceilingMicroEur = (stored: string | null | undefined): number =>
  microEur(setting("ceilingEur", stored));

/** The admin's settings, over the defaults. */
export async function fairUse(db: D1Database): Promise<FairUse> {
  const { results } = await db
    .prepare(
      `SELECT key, value FROM portal_settings WHERE key IN (${NAMES.map(() => "?").join(", ")})`,
    )
    .bind(...NAMES.map((name) => KEYS[name]))
    .all<{ key: string; value: string }>();
  const stored = new Map(results.map((row) => [row.key, row.value]));
  const settings = FairUse.safeParse(
    Object.fromEntries(NAMES.map((name) => [name, setting(name, stored.get(KEYS[name]))])),
  );
  return settings.success ? settings.data : FAIR_USE_DEFAULTS;
}

/** Sets them all, with the audit record in the same batch. */
export async function setFairUse(
  db: D1Database,
  actor: Actor,
  input: unknown,
): Promise<FairUse | { error: string; status: 400 }> {
  const settings = FairUse.safeParse(input);
  if (!settings.success)
    return {
      error: `An allowance is from 0 to ${ALLOWANCE_MAX_EUR} euros, the ceiling from 0 to 100,000 euros, a day's limits are whole numbers from 0 to 100,000, and what a member may keep in files is from 0 to ${STORAGE_MAX_GB.toLocaleString("en-GB")} gigabytes.`,
      status: 400,
    };
  const at = now();
  await db.batch([
    auditRecord(
      db,
      actor,
      "fair-use.set",
      null,
      {
        beforeSql: settingsBefore(
          Object.fromEntries(
            NAMES.map((name) => [name, { key: KEYS[name], unset: FAIR_USE_DEFAULTS[name] }]),
          ),
        ),
        after: settings.data,
      },
      at,
    ),
    ...NAMES.map((name) =>
      db
        .prepare(
          `INSERT INTO portal_settings (key, value, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .bind(KEYS[name], String(settings.data[name]), at),
    ),
  ]);
  return settings.data;
}

/** Sets one member's monthly allowance, in euros, with the audit record in the same batch. */
export async function setAllowance(
  db: D1Database,
  actor: Actor,
  id: string,
  eur: number,
): Promise<{ allowanceEur: number } | { error: string; status: 400 | 404 }> {
  if (typeof id !== "string" || !Number.isFinite(eur) || eur < 0 || eur > ALLOWANCE_MAX_EUR)
    return { error: `An allowance is from 0 to ${ALLOWANCE_MAX_EUR} euros a month.`, status: 400 };
  const after = microEur(eur);
  const at = now();
  const [, changed] = await db.batch([
    auditRecord(
      db,
      actor,
      "member.allowance",
      id,
      {
        beforeSql: {
          sql: `(SELECT json_object('eur', monthly_budget_micro_eur / ${MICRO}.0) FROM users WHERE id = ?)`,
          binds: [id],
        },
        after: { eur: after / MICRO },
      },
      at,
      { sql: "EXISTS (SELECT 1 FROM users WHERE id = ? AND removal_at IS NULL)", binds: [id] },
    ),
    db
      .prepare(
        "UPDATE users SET monthly_budget_micro_eur = ?, updated_at = ? WHERE id = ? AND removal_at IS NULL",
      )
      .bind(after, at, id),
  ]);
  if (changed?.meta.changes !== 1) return { error: "no such member", status: 404 };
  return { allowanceEur: after / MICRO };
}

/** A gigabyte as the portal writes sizes: a thousand million bytes. */
const GB = 1_000_000_000;

/** What one member may keep in files, in bytes: the admin's setting, or the default (decision 870). */
export async function storageLimitBytes(db: D1Database): Promise<number> {
  const stored = await db
    .prepare("SELECT value FROM portal_settings WHERE key = ?")
    .bind(KEYS.storageGb)
    .first<{ value: string }>();
  return Math.round(Math.min(setting("storageGb", stored?.value), STORAGE_MAX_GB) * GB);
}

/**
 * The level an account is at now: its own spend this month against its allowance, and never
 * better than "essential-only" once everyone together has reached the ceiling.
 */
export async function fairUseLevel(
  given: D1Database,
  userId: string,
  at = now(),
): Promise<BudgetLevel> {
  // The register's, wherever the caller's library is (decision 1007).
  const db = registerOf(given);
  const row = await db
    .prepare(
      `SELECT
         (SELECT COALESCE(SUM(cost_micro_eur), 0) FROM usage
            WHERE user_id = ?1 AND created_at >= ?2) AS spent,
         (SELECT monthly_budget_micro_eur FROM users WHERE id = ?1) AS allowance,
         (SELECT micro_eur FROM spend_months WHERE month = ?2) AS everyone,
         (SELECT value FROM portal_settings WHERE key = ?3) AS ceiling`,
    )
    .bind(userId, monthStart(at), KEYS.ceilingEur)
    .first<{
      spent: number;
      allowance: number | null;
      everyone: number | null;
      ceiling: string | null;
    }>();
  return levelFrom(
    row?.spent ?? 0,
    row?.allowance ?? 0,
    row?.everyone ?? 0,
    microEur(setting("ceilingEur", row?.ceiling)),
  );
}

/** The level, from the figures: the account's own, and never better than 100% at the ceiling. */
function levelFrom(
  spent: number,
  allowance: number,
  everyone: number,
  ceiling: number,
): BudgetLevel {
  const own = budgetLevel(spent, allowance);
  return everyone >= ceiling ? worse(own, "essential-only") : own;
}

interface FiguresRow {
  id: string;
  name: string;
  allowance: number;
  spent: number;
  measured: number | null;
  stored: number | null;
}

/** An account's figures of a month: what it may use, what it used, and what it keeps in files. */
const FIGURES = `SELECT u.id, u.name, u.monthly_budget_micro_eur AS allowance,
    (SELECT COALESCE(SUM(g.cost_micro_eur), 0) FROM usage g
       WHERE g.user_id = u.id AND g.created_at >= ?1) AS spent,
    s.measured_at AS measured, MAX(s.measured_bytes + s.delta_bytes, 0) AS stored
  FROM users u LEFT JOIN member_storage s ON s.user_id = u.id`;

/** What everyone's figures are held against: the settings, and the month so far. */
async function monthOf(db: D1Database, at: number) {
  const month = monthStart(at);
  const [settings, everyone] = await Promise.all([
    fairUse(db),
    db
      .prepare("SELECT micro_eur FROM spend_months WHERE month = ?")
      .bind(month)
      .first<{ micro_eur: number }>(),
  ]);
  const spent = everyone?.micro_eur ?? 0;
  const ceiling = microEur(settings.ceilingEur);
  const room = Math.round(settings.storageGb * GB);
  const figures = (row: FiguresRow): FairUseMember => ({
    id: row.id,
    name: row.name,
    allowanceEur: row.allowance / MICRO,
    spentEur: row.spent / MICRO,
    level: levelFrom(row.spent, row.allowance, spent, ceiling),
    // Until the files were measured once, what is known is only what came since: no figure.
    storedBytes: row.measured === null ? null : (row.stored ?? 0),
    measuredAt: row.measured,
    // The same sum the doors hold a file against (`holdRoom`), measured or not.
    full: (row.stored ?? 0) >= room,
  });
  return { month, settings, spent, atCeiling: spent >= ceiling, figures };
}

/** Whether something waits for the account now: work that costs, or a new large file. */
const heldBack = (member: FairUseMember) => member.level !== "normal" || member.full;

/** How much of the allowance is used. Without one, everything that costs waits: all of it. */
const share = (member: FairUseMember) =>
  member.allowanceEur > 0 ? member.spentEur / member.allowanceEur : Number.POSITIVE_INFINITY;

/**
 * Fair use for the admin's portal: the settings, the month so far and the accounts that are not
 * leaving, with each one's allowance, spend and level. Figures of accounts: nothing of a library.
 * Those held back come first, then the one that used most of its allowance (#753), a page at a
 * time after the first `from` of them, or only those held back. So every account's spend is
 * added up for each page, which a sum kept per account and month would spare (#1072). The
 * month's total and the counts are of every account.
 */
export async function fairUseFigures(
  db: D1Database,
  at = now(),
  { from = 0, size = FAIR_USE_PAGE, held = false } = {},
): Promise<PortalFairUse> {
  const skip = Number.isInteger(from) && from > 0 ? from : 0;
  const { month, settings, spent, atCeiling, figures } = await monthOf(db, at);
  const { results } = await db
    .prepare(`${FIGURES} WHERE u.removal_at IS NULL ORDER BY u.created_at, u.id`)
    .bind(month)
    .all<FiguresRow>();
  const all = results.map(figures);
  const waiting = all.filter(heldBack);
  const first = (a: FairUseMember, b: FairUseMember) => {
    const order = Number(heldBack(b)) - Number(heldBack(a));
    // Two without an allowance are equal: their difference is no number.
    return order || (share(a) === share(b) ? 0 : share(b) - share(a));
  };
  // Accounts that are equal stay in the order they were made.
  const listed = (held ? waiting : all).sort(first);
  return {
    settings,
    monthStart: month,
    spentEur: spent / MICRO,
    atCeiling,
    total: listed.length,
    held: waiting.length,
    from: skip,
    members: listed.slice(skip, skip + size),
  };
}

/** One account's figures, whatever its state; null when there is no such account. */
export async function memberFigures(
  db: D1Database,
  id: string,
  at = now(),
): Promise<{ monthStart: number; fairUse: FairUseMember } | null> {
  const { month, figures } = await monthOf(db, at);
  const row = await db.prepare(`${FIGURES} WHERE u.id = ?2`).bind(month, id).first<FiguresRow>();
  return row ? { monthStart: month, fairUse: figures(row) } : null;
}

/**
 * What a member is told: nothing while the Librarian works, and otherwise that it rests until
 * the month turns. Resting begins where work on request waits, at 100% or at the ceiling.
 */
export async function librarianRest(
  db: D1Database,
  userId: string,
  at = now(),
): Promise<LibrarianRest> {
  const level = await fairUseLevel(db, userId, at);
  return level === "essential-only" || level === "resting" ? { until: nextMonthStart(at) } : null;
}

/** The words for a member, wherever work is refused: no amount, no share, no setting. */
export function restingWords(until: number): string {
  const day = new Date(until).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
  return `The Librarian is resting until ${day}. Saving, reading and search go on as always.`;
}

/** Those words now: the Librarian rests until the month turns. */
export const restingNow = (at = now()): string => restingWords(nextMonthStart(at));

/** The first moment of the UTC day `at` falls in: a day's limits turn with it. */
export function dayStart(at: number): number {
  const date = new Date(at);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/**
 * The ledger's name for a save: a row of `usage` that costs nothing. A day's saves are counted
 * from these rows and not from the items, because an item can be deleted for good the moment it
 * was saved: counted by its items, a member who saves and deletes would never reach the number.
 */
export const SAVE_WORKLOAD = "save";

/** What a member is told past the day's saves: no number, and when to come back. */
export const DAY_FULL =
  "The library has taken in as much as it does in one day. Save this again tomorrow.";

/**
 * Thrown where a new item would be made past the day's saves (`Library.createItem`). The limit is
 * asked there and not at the door, because only there is a save known to be new: a save of a page
 * the member already keeps makes no item, costs nothing and is answered with that item on any day.
 */
export class DayFull extends Error {
  constructor() {
    super(DAY_FULL);
    this.name = "DayFull";
  }
}

/**
 * Holds one of a member's saves for the day: a row of `usage` that costs nothing, written only
 * while the day's number has room. The count and the row are one statement, so saves made at
 * once cannot pass the number between them. Null: the day is full.
 *
 * `register` is where the ledger is, which is not where the library is once a member has a store
 * (decision 1004): so a save is held first and its item made after, and `releaseSave` gives the
 * hold back once the library says no item was made. Between the two a failure of the Worker itself leaves a save
 * counted that made nothing, which errs on the side of the limit and costs nothing.
 */
export async function holdSave(
  register: D1Database,
  userId: string,
  at = now(),
): Promise<string | null> {
  const stored = await register
    .prepare("SELECT value FROM portal_settings WHERE key = ?")
    .bind(KEYS.dailySaves)
    .first<{ value: string }>();
  const id = newId();
  const held = await register
    .prepare(
      `INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at)
       SELECT ?1, ?2, ?3, 'essential', 1, 0, 0, ?4
       FROM (SELECT COALESCE(SUM(input_units), 0) AS saved FROM usage
               WHERE user_id = ?2 AND workload = ?3 AND created_at >= ?5) AS today
       WHERE today.saved < ?6`,
    )
    .bind(id, userId, SAVE_WORKLOAD, at, dayStart(at), setting("dailySaves", stored?.value))
    .run();
  return held.meta.changes > 0 ? id : null;
}

/** Gives back a hold whose item was not made. Safe to do twice. */
export async function releaseSave(register: D1Database, userId: string, id: string): Promise<void> {
  await register
    .prepare("DELETE FROM usage WHERE user_id = ? AND id = ? AND workload = ?")
    .bind(userId, id, SAVE_WORKLOAD)
    .run();
}

/** The ledger's name for a post read from X: a row of `usage`, as a model call is. */
export const X_WORKLOAD = "x";

/**
 * Holds posts of a member's day for a read of X that is about to be made: a row of `usage`, at no
 * cost yet, written only while the day's number has room. The count and the row are one
 * statement, so reads made at once (an import, several queue consumers) cannot pass the number
 * between them, as reads that each looked first and booked after could. Its id comes back for the
 * settling (`Ledger.settleX`), which gives the row what X really returned.
 *
 * The hold is `posts`, or what is left of the day when that is less, so the day's last posts stay
 * usable; a long thread can then return more than was held, and that one read is all the number
 * can be passed by. "full" when the day is, and null when the account rests or the admin allows no
 * posts at all: nothing is spent for a resting account, and its saves of X links read the page. A read that never settles (the Worker
 * stopped under it) leaves its hold, which costs the member posts of that day and nobody money.
 */
export async function holdXPosts(
  given: D1Database,
  userId: string,
  posts: number,
  at = now(),
): Promise<{ id: string } | "full" | null> {
  // The register's, wherever the caller's library is (decision 1007).
  const db = registerOf(given);
  if (posts <= 0) return null;
  if ((await fairUseLevel(db, userId, at)) === "resting") return null;
  const stored = await db
    .prepare("SELECT value FROM portal_settings WHERE key = ?")
    .bind(KEYS.dailyXPosts)
    .first<{ value: string }>();
  const most = setting("dailyXPosts", stored?.value);
  if (most <= 0) return null;
  const id = newId();
  const held = await db
    .prepare(
      `INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at)
       SELECT ?1, ?2, ?3, 'essential', MIN(?4, ?7 - today.posts), 0, 0, ?5
       FROM (SELECT COALESCE(SUM(input_units), 0) AS posts FROM usage
               WHERE user_id = ?2 AND workload = ?3 AND created_at >= ?6) AS today
       WHERE today.posts < ?7`,
    )
    .bind(id, userId, X_WORKLOAD, posts, at, dayStart(at), most)
    .run();
  return held.meta.changes > 0 ? { id } : "full";
}

/** Whether everyone together has reached the month's ceiling: the app's own upkeep waits then. */
export async function atCeiling(given: D1Database, at = now()): Promise<boolean> {
  // The register's, wherever the caller's library is (decision 1007).
  const db = registerOf(given);
  const row = await db
    .prepare(
      `SELECT (SELECT micro_eur FROM spend_months WHERE month = ?1) AS everyone,
              (SELECT value FROM portal_settings WHERE key = ?2) AS ceiling`,
    )
    .bind(monthStart(at), KEYS.ceilingEur)
    .first<{ everyone: number | null; ceiling: string | null }>();
  return (row?.everyone ?? 0) >= microEur(setting("ceilingEur", row?.ceiling));
}
