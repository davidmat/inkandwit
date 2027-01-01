-- Migration 0079: how much of a run's input came from the provider's prompt cache (decision 1590).
-- Both are part of input_units. A run from before this has 0 in each, and its cost was booked as if
-- nothing had been cached.
ALTER TABLE run_scores ADD COLUMN cache_read_units INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_scores ADD COLUMN cache_write_units INTEGER NOT NULL DEFAULT 0;
