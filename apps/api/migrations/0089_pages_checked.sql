-- The sentences of a page's revision that code found reason to check against their sources
-- (decision 1832): a JSON list of { sentence, why, looked }. NULL for a revision written before
-- this, which upkeep looks at when it comes to the page, and for a source page, which is not.
ALTER TABLE page_revisions ADD COLUMN doubts TEXT;
-- The few revisions that have any, for the pages to check of one member.
CREATE INDEX page_revisions_doubted ON page_revisions (user_id, page_id, revision)
  WHERE doubts IS NOT NULL AND doubts <> '[]';

-- For each place a page cites an item, in the order of its body, the passage of the item the
-- sentence rests on (decision 1838): JSON, [{"quote", "verbatim"} or null]. Found when the page is
-- written. NULL: written before this.
ALTER TABLE page_citations ADD COLUMN passages TEXT;

-- When the Librarian was last asked to answer a comment and how often since its last message, so a
-- comment whose run never started or ended without an answer is asked again (decision 1836), and
-- when fair use last put it off.
ALTER TABLE page_comments ADD COLUMN tried_at INTEGER;
ALTER TABLE page_comments ADD COLUMN tries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE page_comments ADD COLUMN rested_at INTEGER;
CREATE INDEX page_comments_waiting ON page_comments(user_id, updated_at)
  WHERE state <> 'answered' AND deleted_at IS NULL;
