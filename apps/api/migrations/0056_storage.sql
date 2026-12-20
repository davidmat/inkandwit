-- What a member stores (milestone 19, issue #427; decisions 767 and 870).

-- One row an account: what it keeps in files in R2, in bytes. The number is measured from the
-- files themselves by the schedule's step `storage`, a day apart, because only a saved copy has
-- its size in the database: a transcript's audio, a capture's picture and an EPUB's pictures do
-- not. Between two measurements `delta_bytes` carries what is known to have changed: a large file
-- that came (an upload, a file behind a link, a transcript's audio, a capture's picture) and the
-- files of an item deleted for good. So a new file is held against the limit at once, and
-- deleting makes room at once, while the measurement stays the truth.
--
-- A measurement can take more than one run of the schedule: `scan_*` is where it stands. It keeps
-- the last key it counted, which holds ids and no word of a library, and is emptied when the
-- measurement ends. `scan_delta` is what `delta_bytes` was when it began: only that much is taken
-- off at its end, so a file that came while the files were being listed stays counted.
CREATE TABLE member_storage (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  measured_bytes INTEGER NOT NULL DEFAULT 0,
  measured_at INTEGER,                      -- NULL: never measured
  delta_bytes INTEGER NOT NULL DEFAULT 0,   -- came, less went, since the last measurement began
  scan_started_at INTEGER,                  -- NULL: no measurement under way
  scan_prefix INTEGER NOT NULL DEFAULT 0,   -- which of the account's prefixes it is in
  scan_after TEXT,                          -- the last key counted there
  scan_bytes INTEGER NOT NULL DEFAULT 0,
  scan_files INTEGER NOT NULL DEFAULT 0,
  scan_delta INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
