-- The move of a member's library from this database into the member's own store (decisions 998
-- and 1158, #560). One row for a member, for the latest move asked for: how far it got, so that
-- a move that stopped is gone on with, and how it ended. It holds numbers and the app's own
-- words, and nothing of the library.
CREATE TABLE store_moves (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  state TEXT NOT NULL DEFAULT 'asked'
    CHECK (state IN ('asked', 'waiting', 'copying', 'checking', 'leaving', 'done', 'failed')),
  table_at INTEGER NOT NULL DEFAULT 0,   -- how many tables are done in this state
  row_at INTEGER NOT NULL DEFAULT 0,     -- the number of the last row done in the table under way
  counts TEXT NOT NULL DEFAULT '{}',     -- rows in each table that was compared, as JSON
  sums TEXT NOT NULL DEFAULT '',         -- the sums so far of the table being compared, as JSON
  rows INTEGER NOT NULL DEFAULT 0,       -- rows copied
  tries INTEGER NOT NULL DEFAULT 0,      -- steps that failed one after another
  restarts INTEGER NOT NULL DEFAULT 0,   -- copies begun again because the two places differed
  lease_until INTEGER NOT NULL DEFAULT 0,-- a step is at work until then
  asked_at INTEGER NOT NULL,
  began_at INTEGER,
  turned_at INTEGER,                     -- when the flag turned to `own`: the rows here leave after it
  touched_at INTEGER NOT NULL DEFAULT 0, -- when a step last got somewhere
  ended_at INTEGER,
  reason TEXT                            -- why it failed, one of the app's own words
);
CREATE INDEX store_moves_open ON store_moves(touched_at) WHERE ended_at IS NULL;

-- The accounts whose library is on its way, which the step `moves` looks through for one that
-- no move holds any more.
CREATE INDEX users_moving ON users(id) WHERE store = 'moving';
