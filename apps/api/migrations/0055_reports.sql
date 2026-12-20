-- Report a problem (milestone 19, criterion 19; decisions 763 and 847).

-- A page its member shared with the admin, to have a problem with it looked at. While a row is
-- open (`ended_at` is NULL and `expires_at` is ahead), the admin's portal may show the item's
-- address and its saved copy, and nothing else of the library. A share ends thirty days after it
-- was made, or when its member stops it or deletes the page for good. An ended row is deleted by
-- the schedule's next sweep, and what stays is the line of the member's activity log. One open
-- share an item.
CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  item_id TEXT NOT NULL REFERENCES items(id),
  note TEXT NOT NULL DEFAULT '',       -- what is wrong, in the member's words; emptied when the share is stopped
  activity_id TEXT NOT NULL,           -- the line of the member's activity log that says so
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  ended_at INTEGER,                    -- when its member stopped it; NULL while it is shared or ran out
  opened_at INTEGER                    -- when an admin first opened it; NULL while none has
);
CREATE UNIQUE INDEX reports_open ON reports(item_id) WHERE ended_at IS NULL;
CREATE INDEX reports_user ON reports(user_id, created_at DESC);

-- The share is a line of its member's activity log, written by the owner of the library: a fourth
-- role beside the Librarian, the Publicist and a connected assistant. SQLite cannot change a CHECK
-- constraint in place, so the table is rebuilt as it is, with the one more role. Nothing
-- references it.
CREATE TABLE activities_next (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('librarian', 'publicist', 'assistant', 'owner')),
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  reason TEXT NOT NULL,
  undo TEXT NOT NULL,
  run_id TEXT,
  origin TEXT,
  undone_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  card_id TEXT                         -- the changes card that reported it; '' for actions older than those cards
);
INSERT INTO activities_next (id, user_id, role, action, target_type, target_id, summary, reason, undo, run_id, origin, undone_at, created_at, updated_at, card_id)
SELECT id, user_id, role, action, target_type, target_id, summary, reason, undo, run_id, origin, undone_at, created_at, updated_at, card_id
FROM activities;
DROP TABLE activities;
ALTER TABLE activities_next RENAME TO activities;
CREATE INDEX activities_user_created ON activities(user_id, created_at DESC, id);
