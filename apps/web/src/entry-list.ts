/**
 * The rows of a list of Feeds, as pure functions (decision 1680): the order the API lists them in,
 * and how a list that is on screen takes in what a later answer holds without losing a row.
 */
import type { Entry } from "@library/schema";

/** One answer of `GET /entries`, or several joined. */
export interface Rows {
  entries: Entry[];
  next: string | null;
}

/** Where an entry stands by time; an answer kept from before the API said so gives its dates. */
function placeOf(entry: Entry): number {
  if (entry.sortAt !== undefined) return entry.sortAt;
  const { publishedAt, createdAt } = entry;
  return publishedAt !== null && publishedAt <= createdAt ? publishedAt : createdAt;
}

/** Whether `a` is listed above `b`: newest first, and by id where two share a time. */
export function isAbove(a: Entry, b: Entry): boolean {
  const [x, y] = [placeOf(a), placeOf(b)];
  return x === y ? a.id < b.id : x > y;
}

/** The list with one more row, in its place. */
export function withRow(rows: Entry[], entry: Entry): Entry[] {
  const at = rows.findIndex((row) => isAbove(entry, row));
  return at < 0 ? [...rows, entry] : [...rows.slice(0, at), entry, ...rows.slice(at)];
}

/** Whether the list on screen knows the entry's place: it is not under what was not loaded yet. */
export function hasPlaceFor(rows: Entry[], next: string | null, entry: Entry): boolean {
  const last = rows.at(-1);
  return next === null || (last !== undefined && isAbove(entry, last));
}

/** Whether a fresh answer goes down as far as the list on screen does. */
export function reaches(fresh: Rows, rows: Entry[]): boolean {
  const [end, last] = [fresh.entries.at(-1), rows.at(-1)];
  return fresh.next === null || !last || !end || !isAbove(end, last);
}

/** What a fresh answer holds that the list on screen does not, as far down as that list goes. */
export function newIn(rows: Entry[], next: string | null, fresh: Rows): Entry[] {
  const ids = new Set(rows.map((row) => row.id));
  return fresh.entries.filter((entry) => !ids.has(entry.id) && hasPlaceFor(rows, next, entry));
}

/**
 * The list on screen with a fresh answer taken in: what is new goes to its place, and every row
 * that was there stays, also one the answer no longer holds because it was read. Only where the
 * answer ends above the first row, so that nobody knows what is between, does it take the list's
 * place.
 */
export function merged(rows: Entry[], next: string | null, fresh: Rows): Rows {
  const [first, end] = [rows[0], fresh.entries.at(-1)];
  if (!first || (fresh.next !== null && end && isAbove(end, first))) return fresh;
  const known = new Map(fresh.entries.map((entry) => [entry.id, entry]));
  let all = rows.map((row) => {
    const now = known.get(row.id);
    // The newer of the two: a row marked a moment ago is not undone by an answer from before.
    return now && now.updatedAt > row.updatedAt ? now : row;
  });
  const deeper = reaches(fresh, rows);
  const arrived = deeper
    ? fresh.entries.filter((entry) => !all.some((row) => row.id === entry.id))
    : newIn(rows, next, fresh);
  for (const entry of arrived) all = withRow(all, entry);
  return { entries: all, next: deeper ? fresh.next : next };
}
