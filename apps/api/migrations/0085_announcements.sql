-- A message from the admin to every member, shown in the app (#760, decision 1568). The words are
-- emptied when the admin takes one back; the row stays, since the portal says that one went.
CREATE TABLE announcements (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  words TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  withdrawn_at INTEGER                 -- NULL while members are still shown it
);
CREATE INDEX announcements_age ON announcements(created_at);

-- The time of the last message this member put away. NULL while they put none away: they are then
-- shown those sent since they joined.
ALTER TABLE users ADD COLUMN announced_at INTEGER;
