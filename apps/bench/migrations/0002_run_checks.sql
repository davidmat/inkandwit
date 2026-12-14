-- When the site last asked Workflows whether an active run's instance still lives (#280), so the
-- runs it checks next are the ones checked longest ago, not always the oldest.
ALTER TABLE runs ADD COLUMN checked_at INTEGER;
