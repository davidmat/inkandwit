-- Milestone 19, criterion 10 (docs/accounts.md, decision 813): a recovery link. It is a passkey
-- link (decision 578: an invite that names an account, and adds a passkey to it) that the member
-- asked for themself, e-mailed to the account's confirmed address and good for one hour. The
-- column tells the two apart: asking again ends the recovery links sent before, and never a
-- passkey link the owner made by hand.
ALTER TABLE invites ADD COLUMN recovery INTEGER NOT NULL DEFAULT 0;
