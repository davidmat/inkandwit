-- Posts X returned today (decision 1907, #1148): X bills a post once in a UTC day however often it
-- is returned, so the day's count and the ledger take each once. Days that are over go at the next
-- read.
CREATE TABLE x_read_posts (
  day TEXT NOT NULL,                   -- YYYY-MM-DD, UTC
  post_id TEXT NOT NULL,
  PRIMARY KEY (day, post_id)
);

-- What is to be read again of a thread X reported a post of as deleted (decision 1906, #1137):
-- JSON {"posts": its other posts, "without": the deleted ones}. Null: nothing waits.
ALTER TABLE x_captures ADD COLUMN reread TEXT;
