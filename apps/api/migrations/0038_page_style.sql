-- Encyclopedia pages written before the house style (decision 563) are marked for a rewrite of
-- their own: the next compile run rewrites each in the house style, keeping its facts and
-- citations. Source pages are written from their items, and answer pages keep the owner's
-- question and the Chat answer as given: both are left alone.
INSERT INTO encyclopedia_pending (id, user_id, target_type, target_id, reason, created_at)
SELECT lower(hex(randomblob(16))), user_id, 'page', id, 'style', 0
FROM pages
WHERE kind NOT IN ('source', 'answer') AND status = 'active' AND deleted_at IS NULL AND revision > 0
ON CONFLICT (user_id, target_type, target_id)
DO UPDATE SET reason = 'style', taken_at = NULL, given_back = 0;

