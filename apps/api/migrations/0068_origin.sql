-- Where a snapshot's content came from (decision 999, #554): `fetched` by our own servers from a
-- public address, read by a `public-id`, or `private`. Only the first two may ever ask shared work.
-- Every snapshot kept so far is private: nothing recorded what kind of address it was read from.
ALTER TABLE snapshots ADD COLUMN origin TEXT NOT NULL DEFAULT 'private'
  CHECK (origin IN ('fetched', 'public-id', 'private'));
