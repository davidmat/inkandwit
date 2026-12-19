-- Migration 0047: pausing and removing members (milestone 19; docs/accounts.md).

-- A paused account: every door refuses it and nothing runs for it in the background. Its library
-- is untouched, so clearing this restores everything.
ALTER TABLE users ADD COLUMN paused_at INTEGER;
-- Who closed it: the admin in the portal, or the member deleting their own account.
ALTER TABLE users ADD COLUMN paused_by TEXT CHECK (paused_by IN ('admin', 'member'));
-- Set with paused_at when the account is to be removed: from this time on the `removals` step
-- deletes everything of it. Until then the removal can be undone. NULL for a pause.
ALTER TABLE users ADD COLUMN removal_at INTEGER;
CREATE INDEX users_removal ON users(removal_at) WHERE removal_at IS NOT NULL;

-- users.deleted_at is no longer read or written: an account is open, paused, or gone with its
-- row. The column stays for now, so that no deploy has a moment where running code reads a
-- column that is gone.
