-- Issues #1167 and #1171 (docs/generated-feeds.md).
-- When the app last looked for a new recipe by itself, so one broken feed costs one model call a week.
ALTER TABLE feeds ADD COLUMN repair_at INTEGER;
-- When an entry was first on the page: what is served and kept goes by this, not by its date.
ALTER TABLE entries ADD COLUMN first_seen INTEGER;
UPDATE entries SET first_seen = published;
