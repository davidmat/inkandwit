/** Dates as pages show them, in words beside other words. */
import { parseDate } from "../feed/parse";

/**
 * The months as pages in the languages members read write them, whole and cut short, without
 * accents: English, Dutch, German, French, Spanish, Italian, Portuguese, Danish and Swedish.
 */
const MONTHS = [
  "january jan januari januar janner janvier janv enero ene gennaio gen janeiro",
  "february feb februari februar fevrier fevr fev febrero febbraio fevereiro",
  "march mar maart mrt marz mrz mars marzo marco marts",
  "april apr avril avr abril abr aprile",
  "may mei mai maj mayo maggio mag maio",
  "june jun juni juin junio giugno giu junho",
  "july jul juli juillet juil julio luglio lug julho",
  "august aug augustus aout agosto ago augusti",
  "september sept sep septembre septiembre setiembre settembre set setembro",
  "october oct oktober okt octobre octubre ottobre ott outubro out",
  "november nov novembre noviembre novembro",
  "december dec dezember dez decembre diciembre dic dicembre dezembro",
].map((names) => names.split(" "));
const MONTH_OF = new Map(MONTHS.flatMap((names, i) => names.map((name) => [name, i + 1] as const)));
const anyOf = (names: string[]) =>
  `(${names.sort((a, b) => b.length - a.length).join("|")})\\b\\.?`;
const MONTH = anyOf([...MONTH_OF.keys()]);
/** A month and a year with no day, in English alone: "set 2026" and "mars 2026" are no dates there. */
const ENGLISH = anyOf(MONTHS.flatMap(([whole = "", short = ""]) => [whole, short]).concat("sept"));
const DAY = "(\\d{1,2})(?:st|nd|rd|th|er|o|\\.)?";

const ISO = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/;
const EAST_ASIAN = /(\d{4})\s?[年년]\s?(\d{1,2})\s?[月월]\s?(\d{1,2})\s?[日일]/;
/** With dots the day comes first wherever it is written so; with slashes it depends on the country. */
const DOTTED = /\b(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})\b/;
const MONTH_FIRST = new RegExp(`\\b${MONTH}\\s+${DAY},?\\s+(\\d{4})\\b`, "i");
const DAY_FIRST = new RegExp(
  `\\b${DAY}\\s+(?:(?:of|de)\\s+)?${MONTH},?\\s+(?:del?\\s+)?(\\d{4})\\b`,
  "i",
);
const MONTH_ONLY = new RegExp(`\\b${ENGLISH}\\s+(\\d{4})\\b`, "i");
/** A time of day with its zone, after an English date: "at 2:30 PM EST". */
const TIMED =
  /\d{4},?\s+(?:at\s+)?\d{1,2}:\d{2}(?::\d{2})?\s*(?:[ap]m)?\s*(?:GMT|UTC|[ECMP][SD]T)\b/i;

/** A date stands in a few words; a longer text is looked at no further. */
const MAX_TEXT = 1_000;

/**
 * The date in a piece of a page, as the start of that day in UTC unless it gives a time; null
 * when it has none that can be read one way only. `03/04/2026` is one day in one country and
 * another elsewhere, and "2 days ago" is another day at each read, so neither is a date here.
 */
export function pageDate(value: string | null | undefined): number | null {
  const given = value?.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
  if (!given) return null;
  const east = EAST_ASIAN.exec(given);
  if (east) return day(Number(east[1]), Number(east[2]), Number(east[3]));
  const text = given.normalize("NFKD").replace(/\p{M}/gu, "");
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
    const exact = parseDate(text);
    if (exact !== null) return exact;
  }
  const iso = ISO.exec(text);
  if (iso) return day(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const dotted = DOTTED.exec(text);
  if (dotted) return day(Number(dotted[3]), Number(dotted[2]), Number(dotted[1]));
  const monthFirst = MONTH_FIRST.exec(text);
  const timed = monthFirst && TIMED.exec(text);
  if (timed) {
    const exact = parseDate(
      text.slice(monthFirst.index, timed.index + timed[0].length).replace(/,|\bat\b/gi, " "),
    );
    if (exact !== null) return exact;
  }
  if (monthFirst) return day(Number(monthFirst[3]), month(monthFirst[1]), Number(monthFirst[2]));
  const dayFirst = DAY_FIRST.exec(text);
  if (dayFirst) return day(Number(dayFirst[3]), month(dayFirst[2]), Number(dayFirst[1]));
  const monthOnly = MONTH_ONLY.exec(text);
  if (monthOnly) return day(Number(monthOnly[2]), month(monthOnly[1]), 1);
  return null;
}

const month = (name = "") => MONTH_OF.get(name.toLowerCase()) ?? 0;

function day(year: number, monthOfYear: number, dayOfMonth: number): number | null {
  if (year < 1990 || year > 2200) return null;
  const at = Date.UTC(year, monthOfYear - 1, dayOfMonth);
  const date = new Date(at);
  // 31 February is no day.
  return date.getUTCMonth() === monthOfYear - 1 && date.getUTCDate() === dayOfMonth ? at : null;
}
