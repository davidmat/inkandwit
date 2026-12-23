-- Migration 0057: when a member was last seen (decision 990, issue #437). The Librarian's
-- scheduled runs that nobody asked for wait while a member stays away, so an account nobody opens
-- costs nothing. Kept to the hour: it is written at most once an hour per member, when a session
-- is checked. An account that exists today begins as seen when its newest session was made.
ALTER TABLE users ADD COLUMN seen_at INTEGER;
UPDATE users SET seen_at = (SELECT MAX(s.created_at) FROM sessions s WHERE s.user_id = users.id);
