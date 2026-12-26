-- What the libraries that live in stores of their own add to the statistics (decision 1152,
-- #558). The step that counts a day reads this database's tables, and a library in its member's
-- store is not in them: each store tells what it counted, as the difference from what it told
-- before, and the sums are kept here. A row names a day and a figure and never a member, as a
-- row of `stat_days` does. Day 0 holds what there is now (items, pages), one running sum.
CREATE TABLE stat_stores (
  day INTEGER NOT NULL,                -- the first moment of the day, UTC, or 0 for what there is now
  metric TEXT NOT NULL,                -- a figure's name, as in `stat_days`
  value INTEGER NOT NULL,
  PRIMARY KEY (day, metric)
);
