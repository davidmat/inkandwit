-- Fair use (milestone 19, criteria 13 and 14; decisions 767 and 840).

-- What everyone together spent in a month, against the ceiling the admin sets. It is kept apart
-- from `usage`, whose rows are deleted with their member: money that was spent stays spent, so
-- the ceiling does not move when an account is removed. No member is named here.
CREATE TABLE spend_months (
  month INTEGER PRIMARY KEY,           -- the first moment of the month, UTC, in milliseconds
  micro_eur INTEGER NOT NULL
);

-- The month under way starts from what the ledger already holds for it.
INSERT INTO spend_months (month, micro_eur)
SELECT CAST(strftime('%s', 'now', 'start of month') AS INTEGER) * 1000,
       COALESCE(SUM(cost_micro_eur), 0)
FROM usage
WHERE created_at >= CAST(strftime('%s', 'now', 'start of month') AS INTEGER) * 1000;

-- Until now a member set this amount themselves, to anything they liked, and an account began at
-- 50 euros. From here on the admin sets it (decision 840), so every member's account starts
-- again from a new member's allowance, 10 euros (`FAIR_USE_DEFAULTS`, which a test holds this
-- number to). An admin's own account keeps what its owner set: the owner is the one who sets
-- allowances, and their own library must not come to rest at the deploy.
UPDATE users SET monthly_budget_micro_eur = 10000000 WHERE admin = 0;

-- A member's change log carried the budget a member once set for themselves. No answer to a
-- member holds an amount now, so it leaves the rows that are still served to their devices.
UPDATE changes SET fields = json_remove(fields, '$.budgetEur')
WHERE entity = 'membership' AND json_extract(fields, '$.budgetEur') IS NOT NULL;
