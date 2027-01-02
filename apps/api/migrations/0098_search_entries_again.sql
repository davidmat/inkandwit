-- The numbers of the search index's entries, once more (#830, decisions 1518 and 1911). In the
-- minutes after 0093 the release before it still wrote entries and gave them no number here, and
-- took entries out without taking out their number. So every number is written again from the
-- index itself. Of two entries for one thing the one written last stays.
DELETE FROM search_entries;
INSERT OR REPLACE INTO search_entries (entry, user_id, kind, target_id, item_id)
SELECT rowid, user_id, kind, target_id, COALESCE(item_id, '') FROM search_index ORDER BY rowid;

-- An entry without a number could not be found when its thing was deleted, and stayed. The
-- entries of a thing that waits in Deleted with its item are kept, as a restore expects them.
DELETE FROM search_entries WHERE
  (kind = 'item' AND NOT EXISTS (SELECT 1 FROM items t WHERE t.id = target_id))
  OR (kind = 'highlight' AND NOT EXISTS (
    SELECT 1 FROM highlights t LEFT JOIN items i ON i.id = t.item_id
    WHERE t.id = target_id AND (t.deleted_at IS NULL OR t.deleted_at = i.deleted_at)))
  OR (kind = 'note' AND NOT EXISTS (
    SELECT 1 FROM notes t LEFT JOIN items i ON i.id = t.item_id
    WHERE t.id = target_id AND (t.deleted_at IS NULL OR t.deleted_at = i.deleted_at)))
  OR (kind = 'page' AND NOT EXISTS (
    SELECT 1 FROM pages t WHERE t.id = target_id AND t.deleted_at IS NULL AND t.status = 'active'
      AND t.kind <> 'source'));
DELETE FROM search_index WHERE rowid NOT IN (SELECT entry FROM search_entries);
