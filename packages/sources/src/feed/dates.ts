/** Dates as feeds write them. */

/** Zones by their names, in minutes: `Date.parse` knows the American ones and no other. */
const ZONES: Record<string, number> = {
  Z: 0,
  UT: 0,
  UTC: 0,
  GMT: 0,
  WET: 0,
  WEST: 60,
  BST: 60,
  CET: 60,
  MEZ: 60,
  MET: 60,
  CEST: 120,
  MESZ: 120,
  MEST: 120,
  EET: 120,
  SAST: 120,
  EEST: 180,
  MSK: 180,
  IST: 330,
  WIB: 420,
  HKT: 480,
  SGT: 480,
  AWST: 480,
  JST: 540,
  KST: 540,
  ACST: 570,
  AEST: 600,
  ACDT: 630,
  AEDT: 660,
  NZST: 720,
  NZDT: 780,
  BRT: -180,
  ART: -180,
  AKDT: -480,
  AKST: -540,
  HST: -600,
};

/**
 * How the months begin in English, German, Dutch, French, Spanish, Italian and Portuguese, without
 * accents: no beginning here is that of two months.
 */
const MONTHS = [
  "jan ene gen",
  "feb fev fevr",
  "mar maer maa mrt",
  "apr abr avr",
  "may mai mei mag maj",
  "jun juin giu",
  "jul juil lug",
  "aug ago aou",
  "sep set",
  "oct okt ott out",
  "nov",
  "dec dez dic des",
].map((names) => names.split(" "));
const NAMED =
  /^(\d{1,2})\.?[ -](?:de )?(\p{L}{3,})\.?,?[ -](?:de )?(\d{4}|\d{2})(?:,? (?:at )?(\d{1,2}):(\d{2})(?::(\d{2}))?)?(?: ?(.+))?$/u;

/**
 * A feed's date in milliseconds; null when it has none that can be read, or none that can be read
 * one way only (`02/01/2006`). RFC 822 (with or without a weekday, two-digit years, zone names),
 * ISO 8601 (with or without a zone, seconds or its dashes), and a few common slips.
 */
export function parseDate(value: string | null | undefined): number | null {
  const date = value?.trim().replace(/\s+/g, " ").slice(0, 100);
  if (!date) return null;
  const parsed = iso(date) ?? slashed(date) ?? named(date) ?? plain(date);
  if (parsed === null || Number.isNaN(parsed)) return null;
  // Years before the web, or far in the future, are mistakes.
  const year = new Date(parsed).getUTCFullYear();
  return year < 1990 || year > 2200 ? null : parsed;
}

/** ISO 8601, without a zone in UTC and not local time; also without its dashes and colons. */
function iso(date: string): number | null {
  const compact = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(
    date,
  );
  if (compact) {
    const [, y, m, d, hour = "00", minute = "00", second = "00", zone = "Z"] = compact;
    return Date.parse(
      `${y}-${m}-${d}T${hour}:${minute}:${second}${zone.replace(/^(.\d{2})(\d{2})$/, "$1:$2")}`,
    );
  }
  const written = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?))?$/.exec(date);
  return written ? Date.parse(`${written[1]}T${written[2] ?? "00:00"}Z`) : null;
}

/** `13/01/2006`, with or without a time; NaN when its two first numbers could each be the month. */
function slashed(date: string): number | null {
  const parts =
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:,? (\d{1,2}):(\d{2})(?::(\d{2}))?(?: ?([ap])m)?)?$/i.exec(
      date,
    );
  if (!parts) return null;
  const [first, second, year, hour = 0, minute = 0, seconds = 0] = parts
    .slice(1, 7)
    .map((n) => Number(n ?? 0)) as [number, number, number, number?, number?, number?];
  if (first <= 12 && second <= 12 && first !== second) return Number.NaN;
  const [day, month] = first > 12 ? [first, second] : [second, first];
  const half = parts[7]?.toLowerCase();
  const hours = half ? (hour % 12) + (half === "p" ? 12 : 0) : hour;
  return month > 12 ? Number.NaN : Date.UTC(year, month - 1, day, hours, minute, seconds);
}

/** "2 Jan 2006 15:04 CET", with the weekday and the month in any of a few languages. */
function named(date: string): number | null {
  const parts = NAMED.exec(date.replace(/^\p{L}+\.?,? */u, ""));
  if (!parts) return null;
  const [, day, name = "", written = "", hour = "0", minute = "0", second = "0", rest] = parts;
  const plainName = name.toLowerCase().replace(/ä/g, "ae").normalize("NFD").replace(/\p{M}/gu, "");
  const month = MONTHS.findIndex((names) => names.some((n) => plainName.startsWith(n)));
  const zone = offset(rest);
  if (month < 0 || zone === null) return null;
  const year =
    written.length === 4 ? Number(written) : Number(written) + (Number(written) < 50 ? 2000 : 1900);
  return (
    Date.UTC(year, month, Number(day), Number(hour), Number(minute), Number(second)) - zone * 60_000
  );
}

/** What is behind the time, in minutes from UTC; null when nobody here knows it. */
function offset(zone: string | undefined): number | null {
  if (!zone) return 0;
  const number = /^(?:GMT|UTC)?([+-])(\d{2}):?(\d{2})(?: ?\(.*\))?$/i.exec(zone);
  if (number) return (number[1] === "-" ? -1 : 1) * (Number(number[2]) * 60 + Number(number[3]));
  return ZONES[zone.toUpperCase()] ?? null;
}

/** Everything else, as the platform reads it. */
function plain(date: string): number {
  const zone = / ([A-Z]{2,4})$/.exec(date)?.[1];
  const known = zone === undefined ? undefined : ZONES[zone];
  if (known === undefined) return Date.parse(date.replace(/^\p{L}+,\s*/u, ""));
  return (
    Date.parse(`${date.replace(/^\p{L}+,\s*/u, "").slice(0, -(zone?.length ?? 0))}GMT`) -
    known * 60_000
  );
}
