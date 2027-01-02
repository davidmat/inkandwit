-- Whose choice a tag or a Topic on an item is (decision 1840, #1026): the enrichment's, the
-- Librarian's or an outside assistant's. On a row that is deleted it says who took it off. An
-- enrichment changes only what it set itself. Rows from before this count as the enrichment's.
ALTER TABLE item_tags ADD COLUMN set_by TEXT NOT NULL DEFAULT 'enrichment'
  CHECK (set_by IN ('enrichment', 'librarian', 'assistant'));
ALTER TABLE item_topics ADD COLUMN set_by TEXT NOT NULL DEFAULT 'enrichment'
  CHECK (set_by IN ('enrichment', 'librarian', 'assistant'));

-- What an item has had, the rows taken off included, is read at each enrichment.
CREATE INDEX IF NOT EXISTS item_tags_item_fk ON item_tags(item_id);
CREATE INDEX IF NOT EXISTS item_topics_item_fk ON item_topics(item_id);
