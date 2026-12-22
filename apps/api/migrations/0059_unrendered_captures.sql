-- A capture that met page rendering switched off (issue #430, decision 1031).

-- Set on an item's snapshot job when its run needed a browser and the admin had page rendering
-- off: the item failed, or was kept as the little a plain fetch got. Once the switch is on, the
-- schedule tries those items again, oldest first, and any new run of the stage clears the mark.
ALTER TABLE jobs ADD COLUMN unrendered_at INTEGER;
CREATE INDEX jobs_unrendered ON jobs(unrendered_at) WHERE unrendered_at IS NOT NULL;
