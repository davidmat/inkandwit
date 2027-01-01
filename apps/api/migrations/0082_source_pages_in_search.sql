-- Migration 0082: a source page restates its item, so it has no search entry of its own (decision
-- 1854, #1040). The item's entry stays, with its text and its summary.
DELETE FROM search_index WHERE kind = 'page'
  AND target_id IN (SELECT id FROM pages WHERE kind = 'source');
