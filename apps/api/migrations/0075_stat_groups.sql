-- Who comes back (decision 1280, #663): of the members who joined in a month, how many used their
-- library in each week since they joined, and how many reached a first save, highlight, page and
-- question. Each member's store adds one to a sum, once for each figure. A row names a month and a
-- figure and never a member. A deleted account stays in its month (`gone`), or a group would look
-- better for everyone who left it.
CREATE TABLE stat_groups (
  month INTEGER NOT NULL,              -- the first moment of the month they joined in, UTC
  metric TEXT NOT NULL,                -- such as `week.3.active` or `first.save`
  value INTEGER NOT NULL,
  PRIMARY KEY (month, metric)
);
