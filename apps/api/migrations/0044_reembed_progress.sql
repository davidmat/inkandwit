-- Migration 0044: a re-embedding run records when it last moved (#261), so the stalled-stage
-- sweep can start it again when its queue message was dropped after its retries.
ALTER TABLE reembeds ADD COLUMN updated_at INTEGER;
UPDATE reembeds SET updated_at = COALESCE(finished_at, started_at);
