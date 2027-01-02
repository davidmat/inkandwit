-- One row for each entry of the search index, and the number of its row there (#830, decision
-- 1518). The index is a full-text table: it finds words, and a row by its number, and reads every
-- row whole for anything else. Each change of an entry looks its number up here.
--
-- The release before this one writes entries without a row here for as long as its Workers still
-- run. A later migration puts those right (docs/architecture.md, "Search").
CREATE TABLE search_entries (
  entry INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  -- The item it belongs to; empty for what belongs to none, as in the index.
  item_id TEXT NOT NULL DEFAULT '',
  UNIQUE (user_id, kind, target_id)
);
CREATE INDEX search_entries_item ON search_entries(user_id, item_id);

-- Of two entries for one thing, the one written last.
INSERT OR REPLACE INTO search_entries (entry, user_id, kind, target_id, item_id)
SELECT rowid, user_id, kind, target_id, COALESCE(item_id, '') FROM search_index ORDER BY rowid;
DELETE FROM search_index WHERE rowid NOT IN (SELECT entry FROM search_entries);
