-- The pages from before the Encyclopedia and the Bulletin's entries from before it had cards
-- (#832, decision 1910). Migrations 0016 and 0017 carried them over to `pages` and `cards` in
-- December 2026, and nothing has read or written them since. The owner said on 1 January 2027
-- that they may go. They are emptied here, in the release that stops naming them, and dropped in
-- the next one (decision 1088): a row left behind would hold back the highlight or the account it
-- points to.
DELETE FROM concept_page_highlights;
DELETE FROM concept_page_versions;
DELETE FROM concept_pages;
DELETE FROM bulletin_entries;
