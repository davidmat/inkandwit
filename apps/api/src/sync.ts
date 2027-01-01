/**
 * What a phone reads to keep a library in step (`GET /sync`, decision 1105): the whole library
 * first, page by page, and then what changed since. The change log says which things changed; the
 * answer holds each as it is now, never the changes that led there, so a page read twice or late
 * changes nothing. The cursor is the API's own: a client keeps it and gives it back as it came, and
 * one the API does not know starts from the beginning.
 */

import type { CollectionItem, SyncGone, SyncPage, SyncText } from "@library/schema";
import { COLLECTION_COLUMNS, type CollectionRow, toCollection } from "./collections";
import type { HighlightRow, NoteRow } from "./highlights";
import { HIGHLIGHT_COLUMNS, NOTE_COLUMNS, toHighlight, toNote } from "./highlights";
import { ITEM_COLUMNS, type ItemRow, toItem } from "./library";
import {
  ENTRY_COLUMNS,
  type EntryRow,
  SOURCE_COLUMNS,
  type SourceRow,
  toEntry,
  toSource,
} from "./periodicals";
import { now } from "./util";

/** Things in a page of the first reading, and rows of the change log looked at for a later one. */
export const WHOLE_PAGE = 200;
export const LOG_PAGE = 500;

/** What the first reading reads, in this order: a list can be drawn from its first page on. */
const PARTS = [
  "item",
  "highlight",
  "note",
  "collection",
  "collection_item",
  "source",
  "entry",
] as const;
type Part = (typeof PARTS)[number];
type Row = { id: string };

const prefixed = (columns: string) => columns.replace(/\w+/g, "t.$&");
/** Still in Feeds (at `?`). One that expires is not said again: a phone knows when it does. */
const THERE = "t.state != 'expired' AND t.expires_at > ?";

/** Where the things of a part are, as `t`, and by what they are read, the newest first.
 * A partial index is named, not left to the planner (decision 997). */
const READ: Record<
  Part,
  { columns: string; table: string; index?: string; also?: string; where?: string; by: string }
> = {
  item: { columns: prefixed(ITEM_COLUMNS), table: "items", by: "created_at" },
  highlight: { columns: prefixed(HIGHLIGHT_COLUMNS), table: "highlights", by: "created_at" },
  note: { columns: prefixed(NOTE_COLUMNS), table: "notes", by: "created_at" },
  collection: { columns: prefixed(COLLECTION_COLUMNS), table: "collections", by: "created_at" },
  collection_item: {
    columns:
      't.id, t.collection_id AS "collectionId", t.item_id AS "itemId", t.created_at AS "createdAt"',
    table: "collection_items",
    index: "INDEXED BY collection_items_made",
    by: "created_at",
  },
  source: { columns: prefixed(SOURCE_COLUMNS), table: "sources", by: "created_at" },
  entry: {
    columns: ENTRY_COLUMNS.replace(/\be\./g, "t."),
    table: "entries",
    index: "INDEXED BY entries_there",
    also: "CROSS JOIN sources s ON s.id = t.source_id AND s.deleted_at IS NULL",
    where: THERE,
    by: "expires_at",
  },
};

/** In the first reading: the log's head when it began, the part, and the last thing given. */
interface Whole {
  head: number;
  part: Part;
  /** When the last thing was made, or for an entry when it leaves. */
  at: number;
  id: string;
}

const START = Number.MAX_SAFE_INTEGER;

function parse(cursor: string | undefined): Whole | number | null {
  const log = /^log\.(\d{1,15})$/.exec(cursor ?? "");
  if (log) return Number(log[1]);
  const whole = /^whole\.(\d{1,15})\.([a-z_]+)\.(\d{1,16})\.(.*)$/.exec(cursor ?? "");
  if (!whole || !PARTS.includes(whole[2] as Part)) return null;
  const [, head, part, at, id] = whole as unknown as [string, string, Part, string, string];
  return { head: Number(head), part, at: Number(at), id };
}

type Things = Pick<
  SyncPage,
  | "items"
  | "texts"
  | "highlights"
  | "notes"
  | "collections"
  | "collectionItems"
  | "sources"
  | "entries"
  | "gone"
>;

/** These rows as the API gives the things they are. */
async function things(
  db: D1Database,
  userId: string,
  rows: Partial<Record<Part, Row[]>>,
  texts: string[],
): Promise<Things> {
  return {
    items: ((rows.item ?? []) as ItemRow[]).map(toItem),
    texts: await textsOf(db, userId, texts),
    highlights: ((rows.highlight ?? []) as HighlightRow[]).map((row) => toHighlight(row)),
    notes: ((rows.note ?? []) as NoteRow[]).map((row) => toNote(row)),
    collections: ((rows.collection ?? []) as CollectionRow[]).map(toCollection),
    // Named one by one: the first reading's rows carry the place in it as well.
    collectionItems: ((rows.collection_item ?? []) as CollectionItem[]).map(
      ({ id, collectionId, itemId, createdAt }) => ({ id, collectionId, itemId, createdAt }),
    ),
    sources: ((rows.source ?? []) as SourceRow[]).map((row) => {
      const { unreadCount: _count, ...source } = toSource(row);
      return source;
    }),
    entries: ((rows.entry ?? []) as EntryRow[]).map(toEntry),
    gone: [],
  };
}

export async function syncPage(
  db: D1Database,
  userId: string,
  cursor: string | undefined,
): Promise<SyncPage> {
  const at = parse(cursor);
  if (typeof at === "number") return since(db, userId, at);
  if (at) return whole(db, userId, at, false);
  // The head is read before the first thing is: what changes from here on is in the log after it.
  const head = await db
    .prepare("SELECT MAX(cursor) AS head FROM changes WHERE user_id = ?")
    .bind(userId)
    .first<{ head: number | null }>();
  const start: Whole = { head: head?.head ?? 0, part: "item", at: START, id: "" };
  return whole(db, userId, start, true);
}

/** The next page of the first reading: things of one kind, the newest first. */
async function whole(
  db: D1Database,
  userId: string,
  from: Whole,
  first: boolean,
): Promise<SyncPage> {
  const { columns, table, index = "", also = "", where, by } = READ[from.part];
  const { results } = await db
    .prepare(
      `SELECT ${columns}, t.${by} AS sync_at FROM ${table} t ${index} ${also}
       WHERE t.user_id = ? AND t.deleted_at IS NULL ${where ? `AND ${where}` : ""}
         AND t.${by} <= ? AND (t.${by} < ? OR t.id > ?)
       ORDER BY t.${by} DESC, t.id LIMIT ?`,
    )
    .bind(userId, ...(where ? [now()] : []), from.at, from.at, from.id, WHOLE_PAGE + 1)
    .all<Row & { sync_at: number }>();
  const rows = results.slice(0, WHOLE_PAGE);
  const last = rows.at(-1);
  const texts = from.part === "item" ? rows.map((row) => row.id) : [];
  const page: SyncPage = {
    ...(await things(db, userId, { [from.part]: rows }, texts)),
    first,
    last: false,
    cursor: "",
    more: true,
  };
  if (results.length > WHOLE_PAGE && last)
    page.cursor = `whole.${from.head}.${from.part}.${last.sync_at}.${last.id}`;
  else {
    const next = PARTS[PARTS.indexOf(from.part) + 1];
    page.cursor = next ? `whole.${from.head}.${next}.${START}.` : `log.${from.head}`;
    page.last = !next;
  }
  return page;
}

/** What changed after a place in the log, as it is now. */
async function since(db: D1Database, userId: string, cursor: number): Promise<SyncPage> {
  const { results } = await db
    .prepare(
      "SELECT cursor, entity, entity_id FROM changes WHERE user_id = ? AND cursor > ? ORDER BY cursor LIMIT ?",
    )
    .bind(userId, cursor, LOG_PAGE + 1)
    .all<{ cursor: number; entity: string; entity_id: string }>();
  const rows = results.slice(0, LOG_PAGE);
  const changed = (entity: string) => [
    ...new Set(rows.filter((row) => row.entity === entity).map((row) => row.entity_id)),
  ];
  const parts = await Promise.all(
    PARTS.map(async (part) => {
      const ids = changed(part);
      return { part, ids, found: await asTheyAre(db, userId, part, ids) };
    }),
  );
  const found = Object.fromEntries(parts.map(({ part, found }) => [part, found]));
  const texts = [...new Set([...changed("content"), ...changed("item")])];
  const gone: SyncGone[] = parts.flatMap(({ part, ids, found }) => {
    const there = new Set(found.map((row) => row.id));
    return ids.filter((id) => !there.has(id)).map((id) => ({ entity: part, id }));
  });
  return {
    ...(await things(db, userId, found, texts)),
    gone,
    first: false,
    last: false,
    cursor: `log.${rows.at(-1)?.cursor ?? cursor}`,
    more: results.length > LOG_PAGE,
  };
}

/** These things as they are now, without those that are deleted or left Feeds. */
async function asTheyAre(
  db: D1Database,
  userId: string,
  part: Part,
  ids: string[],
): Promise<Row[]> {
  if (!ids.length) return [];
  const { columns, table, also = "", where } = READ[part];
  const { results } = await db
    .prepare(
      `SELECT ${columns} FROM json_each(?) j CROSS JOIN ${table} t ON t.id = j.value ${also}
       WHERE t.user_id = ? AND t.deleted_at IS NULL ${where ? `AND ${where}` : ""}`,
    )
    .bind(JSON.stringify(ids), userId, ...(where ? [now()] : []))
    .all<Row>();
  return results;
}

/** When each of these items' texts was last written, for those that have one. */
async function textsOf(db: D1Database, userId: string, ids: string[]): Promise<SyncText[]> {
  if (!ids.length) return [];
  const { results } = await db
    .prepare(
      `SELECT c.item_id AS itemId, c.updated_at AS updatedAt
       FROM json_each(?) j CROSS JOIN contents c ON c.item_id = j.value
       WHERE c.user_id = ? AND c.deleted_at IS NULL`,
    )
    .bind(JSON.stringify(ids), userId)
    .all<SyncText>();
  return results;
}

/** The longest a change is taken to have waited: past it, its age says nothing. */
const LONGEST_WAIT_MS = 365 * 24 * 3600_000;

/**
 * When a change was made (`Change-Age`, decision 1106): now, less the time the client says it
 * waited to be sent. An age and not a time, so a client's clock that is wrong does no harm.
 */
export function madeAt(age: string | undefined, now: number): number {
  const waited = /^\d{1,15}$/.test(age ?? "") ? Number(age) : 0;
  return now - Math.min(waited, LONGEST_WAIT_MS);
}
