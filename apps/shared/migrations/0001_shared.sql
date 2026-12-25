-- Shared work (issue #554, decision 999): work on public content, done once for everybody.
-- Nothing here says who asked for it or who holds a copy: this Worker is never told. It holds no
-- address either: `key` and `source` are hashes, and the work itself is in the bucket.
CREATE TABLE entries (
  kind TEXT NOT NULL,               -- a SharedKind
  key TEXT NOT NULL,                -- the hash the work is kept under
  bytes INTEGER NOT NULL,
  made_at INTEGER NOT NULL,         -- a fetch is good for a day from here
  asked_at INTEGER NOT NULL,        -- other work goes thirty days from here; noted once a day
  PRIMARY KEY (kind, key)
) WITHOUT ROWID;
CREATE INDEX entries_made ON entries (kind, made_at);
CREATE INDEX entries_asked ON entries (asked_at);

-- Which address or public id (its hash) an entry came from, so that all that was made from one
-- page can be removed by its address. The same text can come from two addresses.
CREATE TABLE sources (
  source TEXT NOT NULL,
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  PRIMARY KEY (source, kind, key)
) WITHOUT ROWID;
CREATE INDEX sources_entry ON sources (kind, key);

-- Sources the admin removed: nothing of theirs is given or kept again.
CREATE TABLE removed (
  source TEXT PRIMARY KEY,
  at INTEGER NOT NULL
) WITHOUT ROWID;
