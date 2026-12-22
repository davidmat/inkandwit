-- Data requests (milestone 20, criterion 7; decision 966): what a member asks about the data kept
-- about them, with the day it must be answered by and the admin's answer. Both sides' words are in
-- the row, which only its member and the admin read. The `retention` step deletes it a year after
-- the answer, and it goes with the account.
CREATE TABLE data_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('access', 'correction', 'erasure', 'restriction', 'objection')),
  words TEXT NOT NULL,                 -- what the member asks
  created_at INTEGER NOT NULL,
  due_at INTEGER NOT NULL,             -- a month after it was asked
  answer TEXT,                         -- the admin's words; NULL while it waits
  answered_at INTEGER
);
CREATE INDEX data_requests_user ON data_requests(user_id, created_at DESC);
CREATE INDEX data_requests_open ON data_requests(due_at) WHERE answered_at IS NULL;
CREATE INDEX data_requests_answered ON data_requests(answered_at) WHERE answered_at IS NOT NULL;
