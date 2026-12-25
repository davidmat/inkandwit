-- A read and a step that read whole libraries for something small (issue #505, the load rig).

-- Up next takes the Reading shelf and the few items of the Stacks that the Librarian resurfaced:
-- those few are found here, not by reading the Stacks.
CREATE INDEX items_resurfaced ON items(user_id)
  WHERE shelf = 'stacks' AND resurfaced_at IS NOT NULL AND deleted_at IS NULL;

-- The Encyclopedia step writes the source pages that have no body yet. It found them by reading
-- every page of every library at every run; here are those few.
CREATE INDEX pages_unwritten ON pages(user_id)
  WHERE kind = 'source' AND revision = 0 AND deleted_at IS NULL AND status = 'active';
