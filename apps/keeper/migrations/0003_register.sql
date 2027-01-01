-- Allowed by decision 1501. The list of restores takes one more kind, `register`: the register put
-- in step with the stores after the database went back to an earlier moment (docs/backups.md). A
-- CHECK is changed by making the table again under its own name (decision 1161); nothing points to
-- it, and the keeper that runs until the deploy is over reads and writes the same columns.
PRAGMA defer_foreign_keys = ON;
CREATE TABLE restores_aside AS SELECT * FROM restores;
DROP TABLE restores;
CREATE TABLE restores (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('test', 'member', 'database', 'files', 'register')),
  backup_id TEXT,
  member TEXT,
  replaced INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  rows INTEGER NOT NULL DEFAULT 0,        -- for `register`, accounts that were set right
  skipped INTEGER NOT NULL DEFAULT 0,     -- rows whose parent was deleted while the backup ran
  files INTEGER NOT NULL DEFAULT 0,
  error TEXT
);
INSERT INTO restores (id, kind, backup_id, member, replaced, started_at, finished_at, rows, skipped, files, error)
  SELECT id, kind, backup_id, member, replaced, started_at, finished_at, rows, skipped, files, error
  FROM restores_aside;
DROP TABLE restores_aside;
CREATE INDEX restores_started ON restores(started_at);
