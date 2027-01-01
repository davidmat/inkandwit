-- When the member last set "not for publication" and "do not process" on an item, so that what they
-- set offline and is sent late does not undo a later choice (decisions 1106 and 1430, #714). One for
-- each, since each is set by itself. Null: set before this, and any is later.
ALTER TABLE items ADD COLUMN not_for_publication_set_at INTEGER;
ALTER TABLE items ADD COLUMN do_not_process_set_at INTEGER;
