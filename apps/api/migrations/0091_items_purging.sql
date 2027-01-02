-- An item that is being deleted for good (decision 1516): since when. Its vectors and files go
-- first, found through its rows, and its rows last; what fails in between is finished later.
ALTER TABLE items ADD COLUMN purging_at INTEGER;
CREATE INDEX items_purging ON items(purging_at) WHERE purging_at IS NOT NULL;
