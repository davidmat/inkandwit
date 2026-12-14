-- A forgotten memory's activities kept their undo steps, which held its words, and undoing one
-- brought them back (#263). Forgetting now empties them; this does the same for memories
-- forgotten before.
UPDATE activities SET undo = '[]'
WHERE target_type = 'memory' AND undo != '[]'
  AND target_id IN (SELECT id FROM owner_memories WHERE deleted_at IS NOT NULL);
