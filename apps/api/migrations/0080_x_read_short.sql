-- When X last answered a read that was to replace a kept post with less than its whole thread
-- (decision 1610, #1135). The copy stays as it was, and is not read again for a week. Null: never,
-- or replaced since.
ALTER TABLE x_captures ADD COLUMN read_short_at INTEGER;
-- A new copy takes the place of what the old one was found by.
CREATE INDEX x_capture_posts_capture ON x_capture_posts(capture_id);
