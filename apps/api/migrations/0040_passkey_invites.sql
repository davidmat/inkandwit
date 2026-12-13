-- Decision 578: an invite may name an existing account. Registering with it adds a passkey to
-- that account instead of making a new one (a new relying party after the move to inkandwit.app,
-- or a lost passkey). NULL for an ordinary invite.
ALTER TABLE invites ADD COLUMN user_id TEXT REFERENCES users(id);
