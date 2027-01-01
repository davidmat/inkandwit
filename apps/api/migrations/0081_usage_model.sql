-- Migration 0081: the ledger says which model answered a call and how long it took (#986, decision
-- 1803), and whether it was the workload's fallback (#985, decision 1802). Empty in the rows from
-- before, and in the rows that are no model call (a save, posts read from X).
ALTER TABLE usage ADD COLUMN model TEXT;
ALTER TABLE usage ADD COLUMN duration_ms INTEGER;
ALTER TABLE usage ADD COLUMN fallback INTEGER NOT NULL DEFAULT 0;
