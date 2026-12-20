-- Statistics (milestone 19, criterion 18; decision 843).

-- One figure of one day: a count, a sum or a total of durations over every account together.
-- No member is named, and a figure's name comes from the app's own lists, so the rows stay when
-- an account is removed.
CREATE TABLE stat_days (
  day INTEGER NOT NULL,                -- the first moment of the day, UTC, in milliseconds
  metric TEXT NOT NULL,                -- such as `items.saved` or `pipeline.extract.done`
  value INTEGER NOT NULL,
  PRIMARY KEY (day, metric)
);

-- When each day was last counted, and whether it is over and counted for good. A closed day is
-- never counted again, which is what keeps its totals when the rows they came from are deleted.
CREATE TABLE stat_rolls (
  day INTEGER PRIMARY KEY,
  rolled_at INTEGER NOT NULL,
  closed INTEGER NOT NULL DEFAULT 0
);
