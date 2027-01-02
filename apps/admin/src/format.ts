/** A size of stored files, in the units a thousand apart that the pages write. */
export function size(bytes: number): string {
  const units = ["bytes", "kB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${unit && value < 100 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

export const EUROS = new Intl.NumberFormat("en-IE", {
  style: "currency",
  currency: "EUR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** A time to the minute, in UTC, which it says. */
export const minute = (at: number) =>
  `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** How long ago a time of the last week was; null for an older one, and for one to come. */
export function age(at: number, now = Date.now()): string | null {
  const past = now - at;
  // A moment ahead is another computer's clock, not a time to come.
  if (past < -MINUTE_MS || past >= 7 * DAY_MS) return null;
  if (past < MINUTE_MS) return "just now";
  const [unit, name] =
    past < HOUR_MS ? [MINUTE_MS, "minute"] : past < DAY_MS ? [HOUR_MS, "hour"] : [DAY_MS, "day"];
  const n = Math.floor(past / unit);
  return `${n} ${name}${n === 1 ? "" : "s"} ago`;
}
