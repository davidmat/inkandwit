-- When the member was at the place an item keeps, so that a place noted offline and sent late does
-- not undo a later one (decision 1106, #584). Null: written before this, and any place is later.
ALTER TABLE items ADD COLUMN place_at INTEGER;
