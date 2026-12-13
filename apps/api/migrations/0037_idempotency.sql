-- Epic #131, part 4 (decision 485): the keys of changes the web app's outbox sends. A repeat of
-- a key gets the kept answer instead of applying the change again. Rows older than seven days
-- are removed when the same user next sends a key.
CREATE TABLE idempotency_keys (
  user_id TEXT NOT NULL REFERENCES users(id),
  key TEXT NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  body_hash TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('running', 'done')),
  claim TEXT NOT NULL,     -- the request that holds the key; only it settles or drops the row
  status INTEGER,          -- the kept answer, once done
  content_type TEXT,
  body TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);
CREATE INDEX idempotency_keys_age ON idempotency_keys (user_id, created_at);
