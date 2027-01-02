-- The admin's answer to a page a member shared with Report a problem (#758, decision 1566). An
-- answer ends the share; its row then stays for thirty days, without the member's note, so that
-- the member can read the answer where they reported the page.
ALTER TABLE reports ADD COLUMN answer TEXT;          -- one of REPORT_ANSWERS; NULL while there is none
ALTER TABLE reports ADD COLUMN answer_words TEXT;    -- the admin's own words with it, or NULL
ALTER TABLE reports ADD COLUMN answered_at INTEGER;
