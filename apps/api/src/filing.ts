/**
 * How an item is filed under the tags and Topics a library has: who set one on it, what its
 * nearest neighbours carry, and which tag a proposed one means (decisions 1840 and 1845).
 */
import { normaliseTag, subjectKey } from "@library/ai";
import { queryVectors } from "./vectors";

/** Whose choice a tag or a Topic on an item is, or that it was taken off. */
export type SetBy = "enrichment" | "librarian" | "assistant";

export interface Membership {
  id: string;
  target: string;
  name: string;
  set_by: SetBy;
  deleted_at: number | null;
}

/** An item's tags or Topics with whose choice each is, those taken off included. */
export async function handMade(
  db: D1Database,
  userId: string,
  table: "item_tags" | "item_topics",
  itemId: string,
): Promise<{
  rows: Membership[];
  /** Names a hand set that are on the item. */
  live: string[];
  /** Names, in small letters, a hand took off the item and nobody put back. */
  refused: Set<string>;
}> {
  const [groups, column] =
    table === "item_tags" ? (["tags", "tag_id"] as const) : (["topics", "topic_id"] as const);
  const { results: rows } = await db
    .prepare(
      `SELECT j.id, j.${column} AS target, g.name, j.set_by, j.deleted_at
       FROM ${table} j JOIN ${groups} g ON g.id = j.${column}
       WHERE +j.user_id = ? AND j.item_id = ? ORDER BY j.updated_at`,
    )
    .bind(userId, itemId)
    .all<Membership>();
  const live = rows.filter((r) => r.deleted_at === null);
  const on = new Set(live.map((r) => r.name.toLowerCase()));
  const last = new Map(rows.map((r) => [r.name.toLowerCase(), r]));
  return {
    rows,
    live: live.filter((r) => r.set_by !== "enrichment").map((r) => r.name),
    refused: new Set(
      [...last]
        .filter(([name, row]) => !on.has(name) && row.set_by !== "enrichment")
        .map(([name]) => name),
    ),
  };
}

/** The member's tags, each with the key of what it names, that begin as `tag` does. */
async function tagsLike(
  db: D1Database,
  userId: string,
  tags: string[],
): Promise<{ name: string; key: string }[][]> {
  if (!tags.length) return [];
  const found = await db.batch<{ name: string }>(
    tags.map((tag) => {
      // Names of one stem share its first letters, which the index of names finds.
      const start = subjectKey(tag).split("-")[0]?.replace("~", "") || tag;
      return db
        .prepare(
          `SELECT name FROM tags WHERE user_id = ? AND name >= ? AND name < ? AND deleted_at IS NULL
           ORDER BY name LIMIT 100`,
        )
        .bind(userId, start, `${start}\u{10FFFF}`);
    }),
  );
  return found.map(({ results }) => results.map(({ name }) => ({ name, key: subjectKey(name) })));
}

/**
 * Proposed tags in the form the library has them: the tag of that name, or else one that differs
 * only in its ending ("stencil-duplicator" for "stencil-duplicating").
 */
export async function foldTags(
  db: D1Database,
  userId: string,
  proposed: string[],
): Promise<string[]> {
  const tags = [...new Set(proposed.map(normaliseTag).filter(Boolean))].slice(0, 12);
  const like = await tagsLike(db, userId, tags);
  return tags.map((tag, i) => {
    const key = subjectKey(tag);
    const same = like[i]?.filter((t) => t.key === key) ?? [];
    return (same.find((t) => t.name === tag) ?? same[0])?.name ?? tag;
  });
}

export interface Neighbours {
  /** The member's own passages, notes and items nearest to the item, as lines for a prompt. */
  lines: string[];
  /** How many of the nearest items each Topic holds, by its id. */
  topics: Map<string, number>;
  /** Tags more than one of the nearest items carries, or the nearest one does. */
  tags: string[];
}
export const NO_NEIGHBOURS: Neighbours = { lines: [], topics: new Map(), tags: [] };

const NEAREST_ITEMS = 8;
const NEAREST_LINES = 3;
const NEAREST_TAGS = 4;

/** What of the member's own is nearest in meaning to an item, and how the nearest are filed. */
export async function neighbours(
  db: D1Database,
  vectors: VectorizeIndex,
  userId: string,
  itemId: string,
  vector: number[],
  minSimilarity: number,
): Promise<Neighbours> {
  const hits = (await queryVectors(vectors, userId, vector, 20)).filter(
    (hit) => hit.score >= minSimilarity && !(hit.kind === "item" && hit.id === itemId),
  );
  const ids = (kind: string) => hits.filter((h) => h.kind === kind).map((h) => h.id);
  if (!hits.length) return NO_NEIGHBOURS;
  // A note on the item itself or a passage of it is not something else of the member's.
  const [items, highlights, notes] = await db.batch<{
    id: string;
    title: string | null;
    words: string;
    note: string | null;
  }>([
    db
      .prepare(
        `SELECT i.id, i.title, '' AS words, NULL AS note
         FROM json_each(?2) j CROSS JOIN items i ON i.id = j.value
         WHERE i.user_id = ?1 AND i.deleted_at IS NULL AND i.do_not_process = 0`,
      )
      .bind(userId, JSON.stringify(ids("item").slice(0, NEAREST_ITEMS))),
    db
      .prepare(
        `SELECT h.id, i.title, h.quote AS words, n.body AS note
         FROM json_each(?2) j CROSS JOIN highlights h ON h.id = j.value
         JOIN items i ON i.id = h.item_id AND i.deleted_at IS NULL AND i.do_not_process = 0
         LEFT JOIN notes n ON n.target_type = 'highlight' AND n.target_id = h.id AND n.deleted_at IS NULL
         WHERE h.user_id = ?1 AND h.deleted_at IS NULL AND h.item_id <> ?3 AND h.quote <> ''`,
      )
      .bind(userId, JSON.stringify(ids("highlight")), itemId),
    db
      .prepare(
        `SELECT n.id, i.title, n.body AS words, NULL AS note
         FROM json_each(?2) j CROSS JOIN notes n ON n.id = j.value
         LEFT JOIN items i ON i.id = n.item_id
         WHERE n.user_id = ?1 AND n.deleted_at IS NULL AND n.item_id IS NOT ?3
           AND (n.item_id IS NULL OR (i.deleted_at IS NULL AND i.do_not_process = 0))`,
      )
      .bind(userId, JSON.stringify(ids("note")), itemId),
  ]);
  const rows = {
    item: new Map(items?.results.map((r) => [r.id, r])),
    highlight: new Map(highlights?.results.map((r) => [r.id, r])),
    note: new Map(notes?.results.map((r) => [r.id, r])),
  };
  const lines = hits.flatMap(({ kind, id }) => {
    const row = kind in rows ? rows[kind as keyof typeof rows].get(id) : undefined;
    if (!row) return [];
    const from = row.title ? ` “${row.title}”` : "";
    if (kind === "item") return from ? [`A saved item:${from}`] : [];
    const words = row.words.replace(/\s+/g, " ").slice(0, 280);
    return kind === "highlight"
      ? [
          `A passage they highlighted${from && ` in${from}`}: “${words}”${row.note ? ` (their note: ${row.note.slice(0, 200)})` : ""}`,
        ]
      : [`A note they wrote${from && ` on${from}`}: “${words}”`];
  });

  const near = ids("item").filter((id) => rows.item.has(id));
  const [topics, tags] = await db.batch<{ id: string; name: string; item: string }>([
    db
      .prepare(
        `SELECT t.id, t.name, it.item_id AS item FROM json_each(?2) j
         CROSS JOIN item_topics it ON it.item_id = j.value
         JOIN topics t ON t.id = it.topic_id AND t.deleted_at IS NULL
         WHERE +it.user_id = ?1 AND it.deleted_at IS NULL`,
      )
      .bind(userId, JSON.stringify(near)),
    db
      .prepare(
        `SELECT t.id, t.name, it.item_id AS item FROM json_each(?2) j
         CROSS JOIN item_tags it ON it.item_id = j.value
         JOIN tags t ON t.id = it.tag_id AND t.deleted_at IS NULL
         WHERE +it.user_id = ?1 AND it.deleted_at IS NULL`,
      )
      .bind(userId, JSON.stringify(near)),
  ]);
  const held = new Map<string, number>();
  for (const row of topics?.results ?? []) held.set(row.id, (held.get(row.id) ?? 0) + 1);
  const carried = new Map<string, number>();
  for (const row of tags?.results ?? [])
    carried.set(row.name, (carried.get(row.name) ?? 0) + (row.item === near[0] ? 2 : 1));
  return {
    lines: lines.slice(0, NEAREST_LINES),
    topics: held,
    tags: [...carried]
      .filter(([, n]) => n >= 2)
      .sort(([a, n], [b, m]) => m - n || a.localeCompare(b))
      .slice(0, NEAREST_TAGS)
      .map(([name]) => name),
  };
}
