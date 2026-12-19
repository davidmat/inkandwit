-- Milestone 19, criterion 8 (docs/accounts.md, decision 810): a request for an invitation, made
-- with the form on the landing page. It waits until the admin approves it (an invite is e-mailed
-- to its address) or declines it, and is deleted after 90 days unanswered. It belongs to no
-- account: the address is all that is known of its sender, and where the request came from is
-- not kept. One address waits once.
CREATE TABLE invite_requests (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  -- The line its sender added about themself, if any.
  words TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX invite_requests_created ON invite_requests(created_at);
