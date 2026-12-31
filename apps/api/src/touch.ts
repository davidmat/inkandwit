import { changeRow } from "./changes";

/**
 * Statements that record the owner touching an item: opening it, reading further, a highlight, a
 * note, adding it to a Collection or moving it. A Reading item untouched for 30 days ages into the
 * Archive (decision 207); being ranked in Up next is not a touch.
 */
export function touchStatements(
  db: D1Database,
  userId: string,
  itemId: string,
  at: number,
): D1PreparedStatement[] {
  return [
    db
      .prepare("UPDATE items SET touched_at = ? WHERE user_id = ? AND id = ? AND touched_at < ?")
      .bind(at, userId, itemId, at),
    // Only when touched_at moved: a touch older than the last one changes nothing to sync (#88).
    changeRow(db, userId, "item", itemId, { touchedAt: at }, "upsert", {
      sql: "EXISTS (SELECT 1 FROM items WHERE user_id = ? AND id = ? AND touched_at = ?)",
      bind: [userId, itemId, at],
    }),
  ];
}
