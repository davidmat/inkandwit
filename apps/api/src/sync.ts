/**
 * What a phone reads to keep a library in step (`GET /sync`, decision 1105): the whole library
 * first, page by page, and then what changed since. The change log says which things changed; the
 * answer holds each as it is now, never the changes that led there, so a page read twice or late
 * changes nothing. The cursor is the API's own: a client keeps it and gives it back as it came, and
 * one the API does not know starts from the beginning.
 */
import type { Highlight, Note, SyncGone, SyncPage, SyncText } from "@library/schema";
import type { HighlightRow, NoteRow } from "./highlights";
import { HIGHLIGHT_COLUMNS, NOTE_COLUMNS, toHighlight, toNote } from "./highlights";
import { ITEM_COLUMNS, type ItemRow, toItem } from "./library";

/** Things in a page of the first reading, and rows of the change log looked at for a later one. */
export const WHOLE_PAGE = 200;
export const LOG_PAGE = 500;

/** What the first reading reads, in this order: a list can be drawn from its first page on. */
const PARTS = ["item", "highlight", "note"] as const;
type Part = (typeof PARTS)[number];
const TABLES = { item: "items", highlight: "highlights", note: "notes" } as const;
const COLUMNS = { item: ITEM_COLUMNS, highlight: HIGHLIGHT_COLUMNS, note: NOTE_COLUMNS } as const;

/** In the first reading: the log's head when it began, the part, and the last thing given. */
interface Whole {
  head: number;
  part: Part;
  createdAt: number;
  id: string;
}

const START = Number.MAX_SAFE_INTEGER;

function parse(cursor: string | undefined): Whole | number | null {
  const log = /^log\.(\d{1,15})$/.exec(cursor ?? "");
  if (log) return Number(log[1]);
  const whole = /^whole\.(\d{1,15})\.(item|highlight|note)\.(\d{1,16})\.(.*)$/.exec(cursor ?? "");
  if (!whole) return null;
  const [, head, part, createdAt, id] = whole as unknown as [string, string, Part, string, string];
  return { head: Number(head), part, createdAt: Number(createdAt), id };
}

const empty = (): Pick<SyncPage, "items" | "texts" | "highlights" | "notes" | "gone"> => ({
  items: [],
  texts: [],
  highlights: [],
  notes: [],
  gone: [],
});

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
  const start: Whole = { head: head?.head ?? 0, part: "item", createdAt: START, id: "" };
  return whole(db, userId, start, true);
}

/** The next page of the first reading: things of one kind, the newest first. */
async function whole(
  db: D1Database,
  userId: string,
  from: Whole,
  first: boolean,
): Promise<SyncPage> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS[from.part]} FROM ${TABLES[from.part]}
       WHERE user_id = ? AND deleted_at IS NULL
         AND (created_at < ? OR (created_at = ? AND id > ?)) ORDER BY created_at DESC, id LIMIT ?`,
    )
    .bind(userId, from.createdAt, from.createdAt, from.id, WHOLE_PAGE + 1)
    .all<ItemRow | HighlightRow | NoteRow>();
  const rows = results.slice(0, WHOLE_PAGE);
  const last = rows.at(-1);
  const page: SyncPage = { ...empty(), first, last: false, cursor: "", more: true };
  if (from.part === "item") {
    page.items = (rows as ItemRow[]).map(toItem);
    page.texts = await textsOf(
      db,
      userId,
      page.items.map((item) => item.id),
    );
  } else if (from.part === "highlight")
    page.highlights = (rows as HighlightRow[]).map((row) => toHighlight(row));
  else page.notes = (rows as NoteRow[]).map((row) => toNote(row));

  if (results.length > WHOLE_PAGE && last)
    page.cursor = `whole.${from.head}.${from.part}.${last.created_at}.${last.id}`;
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
  const ids = { item: changed("item"), highlight: changed("highlight"), note: changed("note") };
  const [items, highlights, notes, texts] = await Promise.all([
    now<ItemRow>(db, userId, "item", ids.item),
    now<HighlightRow>(db, userId, "highlight", ids.highlight),
    now<NoteRow>(db, userId, "note", ids.note),
    textsOf(db, userId, [...new Set([...changed("content"), ...ids.item])]),
  ]);
  const found = new Set([...items, ...highlights, ...notes].map((row) => row.id));
  const gone: SyncGone[] = PARTS.flatMap((entity) =>
    ids[entity].filter((id) => !found.has(id)).map((id) => ({ entity, id })),
  );
  return {
    items: items.map(toItem),
    texts,
    highlights: highlights.map((row): Highlight => toHighlight(row)),
    notes: notes.map((row): Note => toNote(row)),
    gone,
    first: false,
    last: false,
    cursor: `log.${rows.at(-1)?.cursor ?? cursor}`,
    more: results.length > LOG_PAGE,
  };
}

/** These things as they are now, without those that are deleted. */
async function now<Row>(db: D1Database, userId: string, part: Part, ids: string[]): Promise<Row[]> {
  if (!ids.length) return [];
  const columns = COLUMNS[part].replace(/\w+/g, "t.$&");
  const { results } = await db
    .prepare(
      `SELECT ${columns} FROM json_each(?) j CROSS JOIN ${TABLES[part]} t ON t.id = j.value
       WHERE t.user_id = ? AND t.deleted_at IS NULL`,
    )
    .bind(JSON.stringify(ids), userId)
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
