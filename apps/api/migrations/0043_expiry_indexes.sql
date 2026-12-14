-- Migration 0043: expired sign-in challenges and sessions are deleted whenever sign-in options
-- are asked for or a session starts (#264); these indexes keep that delete from scanning.
CREATE INDEX auth_challenges_expires ON auth_challenges(expires_at);
CREATE INDEX sessions_expires ON sessions(expires_at);
