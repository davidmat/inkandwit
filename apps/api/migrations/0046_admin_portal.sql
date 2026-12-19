-- Migration 0046: the admin portal (decision 762; docs/admin-portal.md).

-- When a passkey last checked who was using it (a fingerprint, a face or a PIN) to start a
-- session. The portal's sign-in asks for such a check less than five minutes old. NULL: never, as
-- for the extension's sessions, which start from a hand-off, for a passkey that showed presence
-- alone, and for every session from before this column: the first visit to the portal confirms.
ALTER TABLE sessions ADD COLUMN passkey_at INTEGER;

-- One-time sign-in tickets for the portal Worker, bound to the state the portal keeps in a cookie.
-- A table of its own, so a ticket made for the bench opens nothing here.
CREATE TABLE admin_sign_ins (
  ticket_hash TEXT PRIMARY KEY,         -- SHA-256 of the ticket; the ticket itself is never stored
  admin_id TEXT NOT NULL REFERENCES users(id),
  state_hash TEXT NOT NULL,             -- SHA-256 of the portal's state for this sign-in
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX admin_sign_ins_expires ON admin_sign_ins(expires_at);

-- The portal's sessions. They are kept here, not in the portal Worker, which holds no data: every
-- AdminService call names its session and is checked against this table and the admin role.
CREATE TABLE admin_sessions (
  token_hash TEXT PRIMARY KEY,          -- SHA-256 of the cookie value
  admin_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX admin_sessions_admin ON admin_sessions(admin_id);
CREATE INDEX admin_sessions_expires ON admin_sessions(expires_at);

-- What admins did, from any door (the portal, the app's admin page until it goes, a bench run).
-- No foreign key: a record outlives the account that made it. `seq` is the order records were
-- written in, which two records of the same millisecond still have.
CREATE TABLE admin_audit (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  admin_id TEXT NOT NULL,
  admin_name TEXT NOT NULL,             -- as it was at the time
  via TEXT NOT NULL CHECK (via IN ('portal', 'app', 'bench')),
  action TEXT NOT NULL,                 -- such as model.set, invite.create, job.run
  subject TEXT,                         -- what it was done to: a workload, an invite's id, a job
  before TEXT,                          -- JSON, the value before; NULL when there was none
  after TEXT,                           -- JSON, the value after; NULL when it was removed
  created_at INTEGER NOT NULL
);
CREATE INDEX admin_audit_admin ON admin_audit(admin_id, seq);

-- The log only grows: nothing changes or deletes a record. The third trigger closes the way
-- around the other two: INSERT OR REPLACE removes the row it replaces without a delete trigger.
CREATE TRIGGER admin_audit_no_update BEFORE UPDATE ON admin_audit
BEGIN
  SELECT RAISE(ABORT, 'the audit log only grows');
END;
CREATE TRIGGER admin_audit_no_delete BEFORE DELETE ON admin_audit
BEGIN
  SELECT RAISE(ABORT, 'the audit log only grows');
END;
CREATE TRIGGER admin_audit_no_replace BEFORE INSERT ON admin_audit
WHEN EXISTS (SELECT 1 FROM admin_audit WHERE id = NEW.id OR seq = NEW.seq)
BEGIN
  SELECT RAISE(ABORT, 'the audit log only grows');
END;
