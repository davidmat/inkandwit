-- What the keeper did (milestone 21, docs/backups.md). Numbers and names of tables, never a word of
-- a library: `member` is an account's id.
CREATE TABLE backups (
  id TEXT PRIMARY KEY,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  tables INTEGER NOT NULL DEFAULT 0,
  rows INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  files INTEGER NOT NULL DEFAULT 0,       -- files copied by this run, new or changed since the last
  files_bytes INTEGER NOT NULL DEFAULT 0,
  files_gone INTEGER NOT NULL DEFAULT 0,  -- files the library no longer has, kept 28 days more
  error TEXT
);
CREATE INDEX backups_started ON backups(started_at);

CREATE TABLE restores (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('test', 'member', 'database', 'files')),
  backup_id TEXT,
  member TEXT,
  replaced INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  rows INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,     -- rows whose parent was deleted while the backup ran
  files INTEGER NOT NULL DEFAULT 0,
  error TEXT
);
CREATE INDEX restores_started ON restores(started_at);

-- While a restore runs: the ids of what was deleted for good since the backup, which it leaves out.
CREATE TABLE gone (
  restore_id TEXT NOT NULL,
  id TEXT NOT NULL,
  PRIMARY KEY (restore_id, id)
) WITHOUT ROWID;
