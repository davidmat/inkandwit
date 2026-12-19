-- Milestone 19, criterion 10 (docs/accounts.md, decision 813): a recovery link. It is a passkey
-- link (decision 578: an invite that names an account, and adds a passkey to it) that the member
-- asked for themself, e-mailed to the account's confirmed address and good for one hour. The
-- column tells the two apart: an account is sent one such link in the hour a link works for, it
-- is deleted a day after it was made, and it is never on the admin's list of invites. A passkey
-- link the owner made by hand is none of that.
ALTER TABLE invites ADD COLUMN recovery INTEGER NOT NULL DEFAULT 0;
