/**
 * An item's search entry, built whole from what the library holds of it: its text, its summary and
 * key points, its tags and Topics, and what its visual pass noted (decision 1898). Whoever writes
 * the text or the notes again builds the entry with this, so nothing is lost or there twice.
 */
import { describedText } from "@library/reader/text";
import type { Block, VisualScene } from "@library/schema";
import { indexStatements, MAX_BODY } from "./search";

/** The visual pass's notes as indexed for keyword search. */
export function visualIndexText(scenes: VisualScene[]): string {
  return scenes.map((s) => s.text).join("\n");
}

/** What is about to be written, in place of what the library holds now. */
interface Instead {
  title?: string | null;
  blocks?: Block[];
  scenes?: VisualScene[];
  /** The summary, the key points and the names are about to be made again, and added then. */
  enriched?: false;
}

export async function itemEntry(
  db: D1Database,
  userId: string,
  itemId: string,
  instead: Instead = {},
): Promise<D1PreparedStatement[]> {
  const [item, renditions, named] = await Promise.all([
    instead.blocks && instead.title !== undefined
      ? null
      : db
          .prepare(
            `SELECT i.title, c.blocks FROM items i LEFT JOIN contents c ON c.item_id = i.id AND c.deleted_at IS NULL
             WHERE i.user_id = ? AND i.id = ?`,
          )
          .bind(userId, itemId)
          .first<{ title: string | null; blocks: string | null }>(),
    db
      .prepare(
        `SELECT kind, data FROM renditions
         WHERE user_id = ? AND item_id = ? AND kind IN ('summary', 'key_points', 'visual') AND deleted_at IS NULL`,
      )
      .bind(userId, itemId)
      .all<{ kind: string; data: string }>(),
    db
      .prepare(
        `SELECT t.name FROM item_tags x JOIN tags t ON t.id = x.tag_id AND t.deleted_at IS NULL
         WHERE x.user_id = ?1 AND x.item_id = ?2 AND x.deleted_at IS NULL
         UNION ALL
         SELECT t.name FROM item_topics x JOIN topics t ON t.id = x.topic_id AND t.deleted_at IS NULL
         WHERE x.user_id = ?1 AND x.item_id = ?2 AND x.deleted_at IS NULL
         ORDER BY name`,
      )
      .bind(userId, itemId)
      .all<{ name: string }>(),
  ]);
  const kept = (kind: string) => {
    const row = renditions.results.find((rendition) => rendition.kind === kind);
    return row ? (JSON.parse(row.data) as unknown) : null;
  };
  const scenes =
    instead.scenes ?? (kept("visual") as { scenes?: VisualScene[] } | null)?.scenes ?? [];
  const blocks = instead.blocks ?? (JSON.parse(item?.blocks ?? "[]") as Block[]);
  const made = [
    ...(instead.enriched === false
      ? []
      : [
          (kept("summary") as string | null) ?? "",
          ...((kept("key_points") as string[] | null) ?? []),
          named.results.map((row) => row.name).join(" "),
        ]),
    visualIndexText(scenes),
  ]
    .filter(Boolean)
    .join("\n\n");
  // The text goes first, so an excerpt reads as the item does (#499), and leaves room within the
  // entry's limit for what was made of it.
  const text = describedText(blocks).slice(0, Math.max(0, MAX_BODY - made.length - 2));
  return indexStatements(
    db,
    userId,
    "item",
    itemId,
    itemId,
    (instead.title === undefined ? item?.title : instead.title) ?? "",
    [text, made].filter(Boolean).join("\n\n"),
  );
}
