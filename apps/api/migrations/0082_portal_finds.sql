-- What the admin portal finds accounts and records by (#751, #755; docs/admin-portal.md).

-- Accounts: in the order they were made, by the beginning of a name in any case, and the few that
-- are paused or whose member confirmed no address. An address has its index since 0048, and an
-- account on its way out since 0047.
CREATE INDEX users_created ON users(created_at, id);
CREATE INDEX users_name ON users(name COLLATE NOCASE, id);
CREATE INDEX users_paused ON users(paused_at) WHERE paused_at IS NOT NULL;
CREATE INDEX users_unconfirmed ON users(created_at) WHERE email_verified_at IS NULL;

-- The audit log by what was done, by what it was done to, and by when. By whom has its index
-- since 0046. Each keeps the order the records were written in.
CREATE INDEX admin_audit_action ON admin_audit(action, seq);
CREATE INDEX admin_audit_subject ON admin_audit(subject, seq) WHERE subject IS NOT NULL;
CREATE INDEX admin_audit_created ON admin_audit(created_at, seq);
