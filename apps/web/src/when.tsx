/**
 * Dates and ages, said one way (decision 831). Everything the app says about when goes through
 * this file, and `boundary.test.ts` fails on a date formatted anywhere else:
 *
 * - how long ago something happened is relative for a week ("just now", "12 min ago", "3 h ago",
 *   "2 d ago"), then the day ("Dec 9"), with its year once that is not this year ("Dec 9, 2025");
 * - a day that is not an age (a deadline) is that same day form, and a day that dates what a
 *   source says (the day it was published) always names its year ("Dec 9, 2026");
 * - a day named in a sentence has its month written out ("until 1 January"), as the API writes it;
 * - the exact moment ("Dec 9, 2026, 7:00 AM") is in the `title` of the `<time>` element that
 *   `Time` draws, and in its `dateTime` for a machine.
 *
 * The order of a date's parts and the clock (12 or 24 hours) are the reader's own, from the
 * browser, or the page's language where that is another (`locale`, decision 1916), but for the day
 * in an English sentence: the API cannot know the reader's, and writes day, month,
 * year, so the app does too and the sentence reads the same wherever it is met.
 */
import { locale } from "@library/i18n";
import { useMinute } from "./visible";

const MINUTE = 60_000;

const DAY = new Intl.DateTimeFormat(locale(), { day: "numeric", month: "short" });
const DAY_YEAR = new Intl.DateTimeFormat(locale(), {
  day: "numeric",
  month: "short",
  year: "numeric",
});
const UTC_DAY = new Intl.DateTimeFormat(locale(), {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const UTC_DAY_YEAR = new Intl.DateTimeFormat(locale(), {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
// A day in a sentence is written as the API writes it for Chat and for mail (`en-GB` in
// `apps/api/src/members.ts`, `mail.ts` and `fair-use.ts`): day, month, year.
const UTC_WORDS = new Intl.DateTimeFormat(locale() ?? "en-GB", {
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});
const UTC_WORDS_YEAR = new Intl.DateTimeFormat(locale() ?? "en-GB", {
  dateStyle: "long",
  timeZone: "UTC",
});
const EXACT = new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short" });
const TIME_OF_DAY = new Intl.DateTimeFormat(locale(), { timeStyle: "short" });
const MONTH = new Intl.DateTimeFormat(locale(), { month: "short", year: "numeric" });
const HEADING = new Intl.DateTimeFormat(locale(), {
  weekday: "long",
  month: "long",
  day: "numeric",
});
const HEADING_YEAR = new Intl.DateTimeFormat(locale(), {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});

/** "Dec 9", and "Dec 9, 2025" once the year is not this one: a day, where the reader is. */
export function day(at: number, now = Date.now()): string {
  return new Date(at).getFullYear() === new Date(now).getFullYear()
    ? DAY.format(at)
    : DAY_YEAR.format(at);
}

/** "Dec 9, 2026", this year too: the day that dates something, such as when it was published. */
export function dated(at: number): string {
  return DAY_YEAR.format(at);
}

/**
 * A day that was stored as a day (`2027-01-08`: a deadline, the day a source was published), in
 * the same form. It is that day wherever the reader is. Null for anything that is not a day.
 */
export function isoDay(
  written: string | null | undefined,
  /** `dated` says the year also when it is this one: the day is there to date something. */
  { now = Date.now(), dated = false }: { now?: number; dated?: boolean } = {},
): string | null {
  if (!written || !/^\d{4}-\d{2}-\d{2}$/.test(written)) return null;
  const at = Date.parse(`${written}T00:00:00Z`);
  if (Number.isNaN(at)) return null;
  return !dated && new Date(at).getUTCFullYear() === new Date(now).getFullYear()
    ? UTC_DAY.format(at)
    : UTC_DAY_YEAR.format(at);
}

/**
 * A day named in a sentence, with its month written out: "It will be gone for good on 18 January
 * 2027.", "The Librarian is resting until 1 January." The API writes the same sentences for Chat
 * and for mail, as day, month and year whoever reads them, and so does this: a sentence reads the
 * same wherever it is met. The day is the server's (UTC), given as a stored day (`2027-01-18`) or
 * as a moment; `near` leaves the year out, for a day that is at most a month away. Null for
 * anything that is not a day.
 */
export function dayInWords(
  when: string | number | null | undefined,
  { near = false }: { near?: boolean } = {},
): string | null {
  if (when === null || when === undefined) return null;
  if (typeof when === "string" && !/^\d{4}-\d{2}-\d{2}$/.test(when)) return null;
  const at = typeof when === "string" ? Date.parse(`${when}T00:00:00Z`) : when;
  if (!Number.isFinite(at)) return null;
  return (near ? UTC_WORDS : UTC_WORDS_YEAR).format(at);
}

/**
 * How long ago something happened: relative for a week, then the day. A moment a little ahead of
 * this clock is "just now"; one further ahead (a feed that dates an entry tomorrow) is its day.
 */
export function ago(at: number, now = Date.now()): string {
  const minutes = Math.round((now - at) / MINUTE);
  if (minutes < -60) return day(at, now);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} d ago`;
  return day(at, now);
}

/** The exact moment, as a `title` says it: "Dec 9, 2026, 7:00 AM". */
export function exact(at: number): string {
  return EXACT.format(at);
}

/** The time of day, for a row under its day's heading: "7:00 AM". */
export function timeOfDay(at: number): string {
  return TIME_OF_DAY.format(at);
}

/** "Dec 2026": the month something began. */
export function monthOf(at: number): string {
  return MONTH.format(at);
}

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();

/** A day as a heading: "Today", "Yesterday", or the day by its name, with another year's year. */
export function dayHeading(at: number, now = Date.now()): string {
  const then = new Date(at);
  const today = new Date(now);
  if (sameDay(then, today)) return "Today";
  if (sameDay(then, new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)))
    return "Yesterday";
  return then.getFullYear() === today.getFullYear() ? HEADING.format(at) : HEADING_YEAR.format(at);
}

/**
 * A moment on the page: what `ago` says of it (or its day, for a moment that is not an age or that
 * dates something, or its time of day under a day's heading), with the exact date and time on
 * hover and for a machine.
 * Nothing for a moment that is no date.
 */
export function Time({
  at,
  now,
  say = "ago",
  className,
}: {
  at: number;
  now?: number;
  /**
   * `ago` for how long ago it happened, `day` for a day that is not an age (a deadline), `dated`
   * for the day something was published, with its year whatever the year, and `time` for the time
   * of day of a row under its day's heading.
   */
  say?: "ago" | "day" | "dated" | "time";
  className?: string;
}) {
  // An age under an hour moves with the clock; an older one is right for long enough.
  const age = (now ?? Date.now()) - at;
  useMinute(say === "ago" && now === undefined && age < 60 * MINUTE);
  if (!Number.isFinite(at)) return null;
  return (
    <time className={className} dateTime={new Date(at).toISOString()} title={exact(at)}>
      {say === "day"
        ? day(at, now)
        : say === "dated"
          ? dated(at)
          : say === "time"
            ? timeOfDay(at)
            : ago(at, now)}
    </time>
  );
}
