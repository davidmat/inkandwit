-- What the load rig found at 100,000 items (issues #504, #505 and #506, docs/scaling.md): steps of
-- the schedule and reads that looked through a whole table, or a member's whole library, for a
-- few rows. Each index here holds only the rows its statement asks for.

-- The stalled-stages step asks for the jobs still queued or running, which is nearly none of them.
CREATE INDEX jobs_open ON jobs(updated_at) WHERE status IN ('queued', 'running');

-- The Bulletin step asks who has housekeeping no card has reported yet.
CREATE INDEX activities_unreported ON activities(action, user_id)
  WHERE card_id IS NULL AND role = 'librarian' AND origin IS NULL AND undone_at IS NULL;

-- The Librarian step asks whether a member has an entry of Periodicals still to read ahead.
CREATE INDEX entries_waiting ON entries(user_id, expires_at)
  WHERE state = 'unread' AND deleted_at IS NULL;

-- One item's tags. Without it the tags of the whole library were read to find them.
CREATE INDEX item_tags_item ON item_tags(user_id, item_id) WHERE deleted_at IS NULL;

-- What the Librarian did for a comment, by the comment: a page's comments ask for it.
CREATE INDEX activities_comment ON activities(user_id, json_extract(origin, '$.commentId'))
  WHERE json_extract(origin, '$.via') = 'comment';

-- The Library's counts by shelf, answered from the index alone.
CREATE INDEX items_shelf_counts ON items(user_id, shelf, deleted_at);
