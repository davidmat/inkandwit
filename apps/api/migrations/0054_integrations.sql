-- The integrations gateway (milestone 19, criterion 16; decision 844).

-- How each outside service last answered. One row a service, named by the app's own list (x,
-- websearch, rendering, transcripts), written after every call. Nothing of a library is here: a
-- failure is kept as a kind (limited, refused, down, unreachable, other), never as the error's
-- words, which can hold an address or a query. A service's switch is a row of `portal_settings`.
CREATE TABLE integration_state (
  id TEXT PRIMARY KEY,
  last_ok_at INTEGER,
  last_failed_at INTEGER,
  last_failure TEXT,
  failing_since INTEGER                -- the first failure since the last success; NULL when the latest call succeeded
);

-- Posts X's compliance check reported as edited (its `rehydrate` action): the captures that hold
-- one are read again, once. A report is kept by the post's id, so that the same report in a later
-- check (the older version's id is still asked about) is never acted on twice. Like the
-- captures, this is not per member.
CREATE TABLE x_edits (
  post_id TEXT PRIMARY KEY,            -- the post X reported as edited
  reported_at INTEGER NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,    -- reads X answered that left no whole copy; given up at two
  read_at INTEGER                      -- when it was done with: read again, or given up; NULL while it waits
);
