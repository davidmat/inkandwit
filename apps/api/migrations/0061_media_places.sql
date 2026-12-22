-- Where the member stopped in the long videos and recordings of an item's body (docs/mixed-media.md,
-- step 3; decision 1055): JSON, a list of { "src", "at" }, at most twenty, the newest last.
ALTER TABLE items ADD COLUMN media_places TEXT NOT NULL DEFAULT '[]';
