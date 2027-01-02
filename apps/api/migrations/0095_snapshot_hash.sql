-- A file a member uploads is looked for among what they keep, by the hash of its bytes (decision
-- 1885); without this every copy they keep is read for it.
CREATE INDEX snapshots_hash ON snapshots(user_id, content_hash);
