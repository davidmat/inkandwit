/** Dates as pages show them, in words beside other words. */
import { parseDate } from "../feed/parse";

const MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const DAY = "(\\d{1,2})(?:st|nd|rd|th)?";
const MONTHS = "janfebmaraprmayjunjulaugsepoctnovdec";

const ISO = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/;
const MONTH_FIRST = new RegExp(`\\b(${MONTH})\\s+${DAY},?\\s+(\\d{4})\\b`, "i");
const DAY_FIRST = new RegExp(`\\b${DAY}\\s+(?:of\\s+)?(${MONTH}),?\\s+(\\d{4})\\b`, "i");
const MONTH_ONLY = new RegExp(`\\b(${MONTH})\\s+(\\d{4})\\b`, "i");

/**
 * The date in a piece of a page, as the start of that day in UTC unless it gives a time; null
 * when it has none that can be read one way only. `03/04/2026` is one day in one country and
 * another elsewhere, and "2 days ago" is another day at each read, so neither is a date here.
 */
export function pageDate(value: string | null | undefined): number | null {
  const text = value?.replace(/\s+/g, " ").trim();
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
    const exact = parseDate(text);
    if (exact !== null) return exact;
  }
  const iso = ISO.exec(text);
  if (iso) return day(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const monthFirst = MONTH_FIRST.exec(text);
  if (monthFirst) return day(Number(monthFirst[3]), month(monthFirst[1]), Number(monthFirst[2]));
  const dayFirst = DAY_FIRST.exec(text);
  if (dayFirst) return day(Number(dayFirst[3]), month(dayFirst[2]), Number(dayFirst[1]));
  const monthOnly = MONTH_ONLY.exec(text);
  if (monthOnly) return day(Number(monthOnly[2]), month(monthOnly[1]), 1);
  return null;
}

function month(name: string | undefined): number {
  return MONTHS.indexOf((name ?? "").slice(0, 3).toLowerCase()) / 3 + 1;
}

function day(year: number, monthOfYear: number, dayOfMonth: number): number | null {
  if (year < 1990 || year > 2200) return null;
  const at = Date.UTC(year, monthOfYear - 1, dayOfMonth);
  const date = new Date(at);
  // 31 February is no day.
  return date.getUTCMonth() === monthOfYear - 1 && date.getUTCDate() === dayOfMonth ? at : null;
}
