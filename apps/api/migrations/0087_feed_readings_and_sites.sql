-- When the Librarian may read a member's new feed entries again (decision 1820): a few fuller
-- readings a day instead of one an hour. Asked in the statement that chooses the accounts, so an
-- account that waits takes no place among those of a tick.
ALTER TABLE users ADD COLUMN librarian_feeds_at INTEGER;

-- The items of one site. A save, and now every suggestion, asks whether its page is kept already
-- by looking at the items of that site, which read the whole library without this. Not a partial
-- index: the planner then takes it for statements that ask for no site, and reads every item.
CREATE INDEX items_site ON items(user_id, site);
