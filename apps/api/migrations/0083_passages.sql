-- Migration 0083: how many vectors an item's text has, one for each passage (decision 1855,
-- #1038). They are named `passage:<item>:<n>`, so this number is all it takes to find and delete
-- them. NULL: not made yet, which the scheduled step `summaries` does a few at a time.
ALTER TABLE items ADD COLUMN passages INTEGER;
CREATE INDEX items_without_passages ON items (id)
  WHERE passages IS NULL AND enrichment = 'done' AND do_not_process = 0 AND deleted_at IS NULL;
