-- What failed because a service was away is tried again for a day (decision 1081).

-- When a failed stage is tried again, and how often it was. Empty for a failure another try would
-- only repeat (a bot check, a file that is no file).
ALTER TABLE jobs ADD COLUMN again_at INTEGER;
ALTER TABLE jobs ADD COLUMN again INTEGER NOT NULL DEFAULT 0;
CREATE INDEX jobs_again ON jobs(again_at) WHERE again_at IS NOT NULL;

-- Messages the queue gave up on, as they were (decision 1082). A row goes when its message is sent
-- again. One whose tries are over (`again_at` empty) waits for the admin.
CREATE TABLE dead_letters (
  id TEXT PRIMARY KEY,
  user_id TEXT,                         -- none for an admin's run of a background job
  kind TEXT NOT NULL,                   -- the message's stage
  message TEXT NOT NULL,                -- JSON, as the queue carries it
  again_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX dead_letters_again ON dead_letters(again_at) WHERE again_at IS NOT NULL;
CREATE INDEX dead_letters_age ON dead_letters(created_at);
CREATE INDEX dead_letters_user ON dead_letters(user_id);
