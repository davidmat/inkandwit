-- After a recovery by e-mail the new passkey cannot take the account over at once (decision 1084).

-- Until when a passkey made with a link asked for by e-mail opens the account and changes nothing
-- of who can. Empty for every other passkey.
ALTER TABLE credentials ADD COLUMN held_until INTEGER;
-- The passkey a session began with. Empty for one begun with Google, by the extension, or before.
ALTER TABLE sessions ADD COLUMN credential_id TEXT;
