-- When the member last named a Collection and last set its "not for publication", so that what they
-- did offline and is sent late does not undo a later choice (decisions 1106 and 1581, #729). One for
-- each, since each is set by itself. Null: set before this, and any is later.
ALTER TABLE collections ADD COLUMN name_set_at INTEGER;
ALTER TABLE collections ADD COLUMN not_for_publication_set_at INTEGER;

-- A phone's first reading goes through what is in the Collections, the newest first (`GET /sync`).
CREATE INDEX collection_items_made ON collection_items(user_id, created_at DESC, id)
  WHERE deleted_at IS NULL;
