-- Open sign-up (decision 1254, docs/accounts.md): a link somebody asked for with their own
-- address, without an invitation. It is an invite like any other, e-mailed and good once, for an
-- hour. The column tells it apart: what it makes has limits of its own, it is never on the
-- admin's list of invites, and it is deleted a day after it was made when nobody used it.
ALTER TABLE invites ADD COLUMN signup INTEGER NOT NULL DEFAULT 0;
-- Which connection asked, as four digits of a hash that many connections share, so that one cannot
-- use up a day's messages. It is emptied after a day.
ALTER TABLE invites ADD COLUMN caller TEXT;
