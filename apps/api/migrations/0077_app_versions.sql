-- Decision 1392: which version of the iPhone app a session was last counted with, and the UTC day it
-- was. The day's figure is a number over every member (`stat_days`); these two only keep one
-- session from being counted twice in a day.
ALTER TABLE sessions ADD COLUMN app_version TEXT;
ALTER TABLE sessions ADD COLUMN app_day INTEGER;
