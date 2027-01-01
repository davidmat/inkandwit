/**
 * Who comes back (decision 1280, #663): of the members who joined in the same month, how many used
 * their library, asked the Librarian and opened the Encyclopedia in each week since they joined,
 * and how many reached a first save, highlight, page and question.
 *
 * - A member's store says so for its member, once for each figure, and notes in its own storage
 *   what it said. The register adds it to a sum, so it holds no row about one member.
 * - A member who stopped coming says nothing, so how many there are is counted from the accounts,
 *   and a deleted account stays in its group (`countGone`): a group that forgot who left would
 *   look better with each one who did.
 * - The admin's own account is in none of it, nor is the App Store reviewer's (decision 1252), nor
 *   a library that is not in a store: how many of those there are is said beside the figures.
 */
import { monthStart } from "@library/ai";
import {
  GROUP_FIRSTS,
  GROUP_SMALLEST,
  GROUP_USES,
  GROUP_WEEKS,
  type GroupFirst,
  type GroupUse,
  type PortalGroup,
  type PortalGroups,
  REMOVAL_GRACE_DAYS,
} from "@library/schema";
import { registerOf } from "./store/database";
import { now } from "./util";

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const GONE = "gone";
const ADD_SQL = `INSERT INTO stat_groups (month, metric, value) VALUES (?, ?, ?)
  ON CONFLICT (month, metric) DO UPDATE SET value = value + excluded.value`;

/**
 * An account that is a member's: not an admin's, and not one opened for the App Store's reviewer.
 * The audit log says which those were, also once the way in was closed and its setting is gone.
 */
export const A_MEMBER = `admin = 0 AND id NOT IN (
  SELECT subject FROM admin_audit WHERE action = 'review.open' AND subject IS NOT NULL)`;

/** What counts as using the library: something the member did with it. */
export const USED = ["saved", "opened", "progress", "highlighted", "done", "archived"];
/** A page of the Encyclopedia was opened (`POST /pages/:id/opened`). */
export const PAGE_OPENED = "page-opened";

const did = (kinds: readonly string[]) => `EXISTS (SELECT 1 FROM events e
    WHERE e.user_id = ?1 AND e.kind IN (${kinds.map((kind) => `'${kind}'`).join(", ")})
      AND e.created_at >= ?2 AND e.created_at < ?3)`;
const ASKED = `EXISTS (SELECT 1 FROM chat_messages m WHERE m.user_id = ?1 AND m.author = 'owner'
      AND m.created_at >= ?2 AND m.created_at < ?3)`;
/** One week of one member: whether each kind of use was there. */
const WEEK_SQL = `SELECT ${ASKED} AS librarian, ${did([PAGE_OPENED])} AS encyclopedia,
  (${did(USED)} OR ${did([PAGE_OPENED])} OR ${ASKED}) AS active`;
/** Whether the member ever did a thing. The page is one the Librarian wrote from what they keep. */
const FIRSTS_SQL = `SELECT
  EXISTS (SELECT 1 FROM items WHERE user_id = ?1) AS save,
  EXISTS (SELECT 1 FROM highlights WHERE user_id = ?1) AS highlight,
  EXISTS (SELECT 1 FROM pages WHERE user_id = ?1) AS page,
  EXISTS (SELECT 1 FROM chat_messages WHERE user_id = ?1 AND author = 'owner') AS question`;

/** What a store said of its member, as it keeps it: names of figures, and when it last looked. */
export interface GroupTold {
  names: string[];
  looked: number;
}

/**
 * Says what is new about one member since the store said it last: from the week of the last look
 * that ended well, so weeks in which none did are not lost, and the first time from the week the
 * member joined.
 */
export async function tellGroup(
  library: D1Database,
  member: string,
  told: GroupTold | undefined,
  at = now(),
): Promise<GroupTold> {
  const known = new Set(told?.names);
  const done = (found: string[] = []): GroupTold => ({ names: [...known, ...found], looked: at });
  const register = registerOf(library);
  const account = await register
    .prepare(`SELECT created_at FROM users WHERE id = ? AND ${A_MEMBER}`)
    .bind(member)
    .first<{ created_at: number }>();
  if (!account) return done();
  const joined = account.created_at;
  const week = Math.floor((at - joined) / WEEK_MS);
  const from = told ? Math.max(0, Math.floor((told.looked - joined) / WEEK_MS)) : 0;
  const weeks: number[] = [];
  for (let k = from; k <= Math.min(week, GROUP_WEEKS - 1); k++)
    if (GROUP_USES.some((use) => !known.has(`week.${k}.${use}`))) weeks.push(k);
  const firsts = GROUP_FIRSTS.some((first) => !known.has(`first.${first}`));
  if (weeks.length === 0 && !firsts) return done();

  const answers = await library.batch<Record<string, number>>([
    ...(firsts ? [library.prepare(FIRSTS_SQL).bind(member)] : []),
    ...weeks.map((k) =>
      library.prepare(WEEK_SQL).bind(member, joined + k * WEEK_MS, joined + (k + 1) * WEEK_MS),
    ),
  ]);
  const found: string[] = [];
  const hear = (prefix: string, row: Record<string, number> | undefined) => {
    for (const [name, there] of Object.entries(row ?? {}))
      if (there === 1 && !known.has(`${prefix}.${name}`)) found.push(`${prefix}.${name}`);
  };
  if (firsts) hear("first", answers[0]?.results[0]);
  weeks.forEach((k, index) => {
    hear(`week.${k}`, answers[index + (firsts ? 1 : 0)]?.results[0]);
  });
  if (found.length > 0)
    await register.batch(
      found.map((metric) => register.prepare(ADD_SQL).bind(monthStart(joined), metric, 1)),
    );
  return done(found);
}

/** An account whose library was in a store was deleted: it stays in its group as one who left. */
export async function countGone(register: D1Database, joined: number): Promise<void> {
  await register.prepare(ADD_SQL).bind(monthStart(joined), GONE, 1).run();
}

/** Months shown, this one included. */
const MONTHS = 6;

/** What the portal's Statistics page shows. */
export async function groups(db: D1Database, at = now()): Promise<PortalGroups> {
  const thisMonth = new Date(monthStart(at));
  const monthAt = (back: number) =>
    Date.UTC(thisMonth.getUTCFullYear(), thisMonth.getUTCMonth() - back, 1);
  const since = monthAt(MONTHS - 1);
  const [accounts, sums, cost, others] = await db.batch<{
    joined?: number;
    month?: number;
    metric?: string;
    value?: number;
    members?: number;
    spent?: number;
  }>([
    db
      .prepare(
        `SELECT created_at AS joined FROM users
         WHERE ${A_MEMBER} AND store = 'own' AND created_at >= ?`,
      )
      .bind(since),
    db.prepare("SELECT month, metric, value FROM stat_groups WHERE month >= ?").bind(since),
    // What one member who uses the app costs: the admin and the reviewer are no test of it.
    db
      .prepare(
        `SELECT COUNT(*) AS members, COALESCE(SUM((SELECT COALESCE(SUM(g.cost_micro_eur), 0)
             FROM usage g WHERE g.user_id = u.id AND g.created_at >= ?1)), 0) AS spent
         FROM users u WHERE ${A_MEMBER} AND u.seen_at >= ?1`,
      )
      .bind(monthStart(at)),
    db
      .prepare(
        `SELECT COUNT(*) AS members FROM users
         WHERE ${A_MEMBER} AND store <> 'own' AND created_at >= ?`,
      )
      .bind(since),
  ]);

  const kept = new Map<number, Record<string, number>>();
  for (const { month = 0, metric = "", value = 0 } of sums?.results ?? [])
    kept.set(month, { ...kept.get(month), [metric]: value });
  const joinedIn = new Map<number, number[]>();
  for (const { joined = 0 } of accounts?.results ?? []) {
    const month = monthStart(joined);
    joinedIn.set(month, [...(joinedIn.get(month) ?? []), joined]);
  }
  const all: PortalGroup[] = [];
  for (let back = 0; back < MONTHS; back++) {
    const month = monthAt(back);
    const sum = kept.get(month) ?? {};
    const gone = sum[GONE] ?? 0;
    // The day one who left joined is not kept, so it counts as the thirtieth after the month
    // began. Its account was closed for the thirty days before it was deleted (`countGone`), so
    // by then every week it did something in has begun for that day too, this month's included.
    const last = Math.min(monthAt(back - 1) - 1, month + REMOVAL_GRACE_DAYS * DAY_MS);
    const joined = [...(joinedIn.get(month) ?? []), ...new Array<number>(gone).fill(last)];
    if (joined.length === 0) continue;
    // A store that said a thing and could not note it says it again, so a sum can come out one
    // too high (as in `stat_days`): never above how many there are.
    const upTo = (most: number, metric: string) => Math.min(most, sum[metric] ?? 0);
    const weeks = [];
    for (let k = 0; k < GROUP_WEEKS; k++) {
      const members = joined.filter((day) => day + k * WEEK_MS <= at).length;
      if (members === 0) break;
      const uses = Object.fromEntries(
        GROUP_USES.map((use) => [use, upTo(members, `week.${k}.${use}`)]),
      ) as Record<GroupUse, number>;
      weeks.push({
        members,
        ended: joined.every((day) => day + (k + 1) * WEEK_MS <= at),
        ...uses,
      });
    }
    const firsts = Object.fromEntries(
      GROUP_FIRSTS.map((first) => [first, upTo(joined.length, `first.${first}`)]),
    ) as Record<GroupFirst, number>;
    all.push({ month, members: joined.length, gone, weeks, firsts });
  }

  const big = (group: PortalGroup) => group.members >= GROUP_SMALLEST;
  const months = all.filter(big);
  const small = add(all.filter((group) => !big(group)));
  return {
    // The small months are in it only when they hold enough members together: otherwise what is
    // left of everyone without the months shown would be the figures of those few.
    everyone: add(small && big(small) ? all : months),
    months,
    hidden: all.length - months.length,
    elsewhere: Number(others?.results[0]?.members) || 0,
    cost: {
      members: Number(cost?.results[0]?.members) || 0,
      microEur: Number(cost?.results[0]?.spent) || 0,
    },
  };
}

/** Every group together: a week holds those whose week it has come to. */
function add(all: PortalGroup[]): PortalGroup | null {
  const [first] = all;
  if (!first) return null;
  const total = (of: (group: PortalGroup) => number) =>
    all.reduce((sum, group) => sum + of(group), 0);
  const length = Math.max(...all.map((group) => group.weeks.length));
  return {
    month: 0,
    members: total((group) => group.members),
    gone: total((group) => group.gone),
    weeks: Array.from({ length }, (_, k) => {
      const there = (of: (week: PortalGroup["weeks"][number]) => number) =>
        total((group) => (group.weeks[k] ? of(group.weeks[k]) : 0));
      return {
        members: there((week) => week.members),
        ended: all.every((group) => group.weeks[k]?.ended === true),
        active: there((week) => week.active),
        librarian: there((week) => week.librarian),
        encyclopedia: there((week) => week.encyclopedia),
      };
    }),
    firsts: Object.fromEntries(
      GROUP_FIRSTS.map((name) => [name, total((group) => group.firsts[name])]),
    ) as Record<GroupFirst, number>,
  };
}
