/**
 * What is written about a thing that is deleted for good (milestone 20, criterion 3). The
 * activity log and the Bulletin's cards quote titles, passages and notes, so the lines and the
 * cards about a thing go with it, wherever it is deleted: an item from Deleted (`deletion.ts`)
 * and what waited its thirty days (`retention.ts`).
 */
import type { SyncedEntity } from "@library/schema";

/**
 * The statements that delete rows of a synced table for good. Their rows in the change log go
 * too, and one stays for each, saying that it is gone. `ids` selects the rows' ids (`id`) for the
 * member `?1`; `at` is the time to write. Each statement ends in a condition, so a caller can
 * add its own.
 */
export function erased(entity: SyncedEntity, table: string, ids: string, at: string): string[] {
  return [
    `DELETE FROM changes WHERE user_id = ?1 AND entity = '${entity}' AND entity_id IN (${ids})`,
    `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
       SELECT ?1, '${entity}', gone.id, 'delete', '{}', ${at} FROM (${ids}) gone WHERE true`,
    // `+`: by these ids, and not by an index of all the member has (#831).
    `DELETE FROM ${table} WHERE +user_id = ?1 AND id IN (${ids})`,
  ];
}

/**
 * The statements that delete what is written about things: the cards that show one of them or
 * list a line about it, then the activity log's lines. `things` selects the things' ids. They run
 * before the things themselves go.
 */
export function wordsAbout(things: string, at: string): string[] {
  const lines = `SELECT a.id FROM activities a INDEXED BY activities_target WHERE a.user_id = ?1 AND a.target_id IN (${things})`;
  const cards = `SELECT c.id FROM cards c WHERE c.user_id = ?1 AND (
      c.subject_id IN (${things})
      OR EXISTS (SELECT 1 FROM json_each(c.refs) r WHERE json_extract(r.value, '$.id') IN (${things}))
      OR EXISTS (SELECT 1 FROM json_each(c.data, '$.lines') l WHERE json_extract(l.value, '$.activityId') IN (${lines})))`;
  return [...erased("card", "cards", cards, at), ...erased("activity", "activities", lines, at)];
}
