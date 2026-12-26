-- When the member last said an entry is read or unread, so that what they did offline and is sent
-- late does not undo a later one (decision 1106, #586). Null: said before this, and any is later.
ALTER TABLE entries ADD COLUMN read_set_at INTEGER;

-- What is still in Periodicals, the newest arrival first: the first reading of a phone (`GET /sync`)
-- goes through it page by page, and never through the entries that expired.
CREATE INDEX entries_there ON entries(user_id, expires_at DESC, id)
  WHERE deleted_at IS NULL AND state != 'expired';
