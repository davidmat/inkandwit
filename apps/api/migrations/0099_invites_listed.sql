-- The invites the portal lists, newest first, a page at a time (#756): those somebody sent, without
-- the links back into an account and those of open sign-up, which share the table.
CREATE INDEX invites_listed ON invites(created_at DESC, id) WHERE recovery = 0 AND signup = 0;
