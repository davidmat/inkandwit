-- Milestone 19, criteria 6 and 7 (docs/accounts.md): an account has one verified, unique e-mail
-- address, and invites are sent to an address, by the admin without limit and by a member from a
-- supply (decisions 764, 765 and 806 to 809).

-- The account's address, lower-cased, and when it was shown to reach its member. An account older
-- than this migration has none until its member adds one in Membership.
ALTER TABLE users ADD COLUMN email TEXT;
ALTER TABLE users ADD COLUMN email_verified_at INTEGER;
-- How many invites this member has been given in all. What is left is this number minus the
-- member's own invites that were used or are still open, so a withdrawn or expired invite comes
-- back by itself. Every account that exists starts with three, as a new member does.
ALTER TABLE users ADD COLUMN invites_granted INTEGER NOT NULL DEFAULT 0;
UPDATE users SET invites_granted = 3;
-- An address is one account's once its member has shown that it is theirs. An address nobody
-- confirmed (an invite the admin passed on by hand) reserves nothing: another account can
-- confirm it, and then takes it (decision 807).
CREATE UNIQUE INDEX users_email ON users(email) WHERE email_verified_at IS NOT NULL;
CREATE INDEX users_email_any ON users(email) WHERE email IS NOT NULL;

-- Who an invite was sent to, and when the mail service took the message. Not sent: the admin was
-- shown the link to pass on, and the address counts as unverified.
ALTER TABLE invites ADD COLUMN email TEXT;
ALTER TABLE invites ADD COLUMN sent_at INTEGER;
-- 1 for an invite a member sent from their supply in the app; 0 for one an admin made.
ALTER TABLE invites ADD COLUMN from_supply INTEGER NOT NULL DEFAULT 0;
CREATE INDEX invites_email ON invites(email) WHERE email IS NOT NULL;
CREATE INDEX invites_created_by ON invites(created_by) WHERE created_by IS NOT NULL;

-- A link sent to an address its member wants on the account. Only the token's hash is kept.
CREATE TABLE email_confirmations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  email TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE INDEX email_confirmations_user ON email_confirmations(user_id);

-- What the admin sets for everyone in the portal: the ceiling on members and a new member's
-- supply of invites. A missing key means the default in the code.
CREATE TABLE portal_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
