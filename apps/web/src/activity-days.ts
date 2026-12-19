/**
 * The activity log as it is read (#369, decision 824): by day, with the same kind of change to
 * one thing on one day folded into one row. In use the log was a wall of "Revised" rows from the
 * Encyclopedia's upkeep, each with its own date and Undo.
 */
import type { Activity } from "@library/schema";

/** One row of the log: a change, or several of the same kind to one thing on one day. */
export interface ActivityGroup {
  key: string;
  /** What the row says: the change's own line, or what the folded ones have in common. */
  summary: string;
  /** Newest first. One change is a plain row. */
  changes: Activity[];
}

export interface ActivityDay {
  /** The local date, `2026-12-19`. */
  key: string;
  label: string;
  groups: ActivityGroup[];
}

/** As many of the same change to one thing on a day as are folded into one row. */
export const FOLD_FROM = 3;

const pad = (n: number) => String(n).padStart(2, "0");

/** The day a moment falls on where the owner is. */
function dayKey(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const DAY_NAME = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  month: "long",
  day: "numeric",
});
const DAY_NAME_YEAR = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});

/** "Today", "Yesterday", or the day by its name, with the year once it is another one. */
export function dayLabel(at: number, now = Date.now()): string {
  const today = new Date(now);
  if (dayKey(at) === dayKey(now)) return "Today";
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (dayKey(at) === dayKey(yesterday.getTime())) return "Yesterday";
  return new Date(at).getFullYear() === today.getFullYear()
    ? DAY_NAME.format(at)
    : DAY_NAME_YEAR.format(at);
}

/**
 * What several summaries of one kind of change have in common: `Revised “Agent scaffolding”` of
 * revisions that each name another section. Cut at a whole word, and the newest summary when
 * they share too little to say what was done.
 */
export function commonSummary(summaries: string[]): string {
  const [first = "", ...rest] = summaries;
  let length = first.length;
  for (const summary of rest) {
    let same = 0;
    while (same < length && same < summary.length && summary[same] === first[same]) same++;
    length = same;
  }
  let common = first.slice(0, length);
  // A word cut in two is not kept: back to the last whole one.
  const cut = /\S$/.test(common) && summaries.some((s) => /^\S/.test(s.slice(length)));
  if (cut) common = common.slice(0, Math.max(0, common.search(/\S+$/)));
  common = common.replace(/[\s(,:;·–-]+$/u, "");
  // A name cut inside its quotation marks (a page renamed that day) says the wrong thing.
  const whole = (common.match(/“/g)?.length ?? 0) === (common.match(/”/g)?.length ?? 0);
  return whole && common.split(/\s+/).filter(Boolean).length >= 2 ? common : first;
}

/**
 * The log by day, newest first, as the list gives it. On a day, three or more changes of one
 * kind to one thing are one row, placed where the newest of them stands.
 */
export function activityDays(activities: Activity[], now = Date.now()): ActivityDay[] {
  const days: ActivityDay[] = [];
  const byKey = new Map<string, ActivityDay>();
  for (const activity of activities) {
    const key = dayKey(activity.createdAt);
    let day = byKey.get(key);
    if (!day) {
      day = { key, label: dayLabel(activity.createdAt, now), groups: [] };
      byKey.set(key, day);
      days.push(day);
    }
    const kind = `${key}:${activity.action}:${activity.targetType}:${activity.targetId}`;
    const group = day.groups.find((g) => g.key === kind);
    if (group) group.changes.push(activity);
    else day.groups.push({ key: kind, summary: activity.summary, changes: [activity] });
  }
  for (const day of days)
    day.groups = day.groups.flatMap((group) =>
      group.changes.length >= FOLD_FROM
        ? [{ ...group, summary: commonSummary(group.changes.map((c) => c.summary)) }]
        : // One or two stay rows of their own, each where it stood.
          group.changes.map((change) => ({
            key: change.id,
            summary: change.summary,
            changes: [change],
          })),
    );
  // Two of a kind that stayed apart are put back in the log's order among the day's rows.
  for (const day of days)
    day.groups.sort((a, b) => (b.changes[0]?.createdAt ?? 0) - (a.changes[0]?.createdAt ?? 0));
  return days;
}
