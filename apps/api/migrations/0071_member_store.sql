-- Where a member's library lives (decisions 998 and 1005, #555): `shared` is this database, as
-- for everybody today; `moving` while the rows are copied into the member's own store; `own`
-- once they are there. Nothing sets it yet but a test: the mover does (#560).
ALTER TABLE users ADD COLUMN store TEXT NOT NULL DEFAULT 'shared'
  CHECK (store IN ('shared', 'moving', 'own'));
