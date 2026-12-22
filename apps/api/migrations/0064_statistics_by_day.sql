-- The statistics step counts what was made in a day (issue #503, docs/scaling.md). It read every
-- row of these tables for each day it counted, because none had an index a day can be asked of.
-- With these, and the step's statements going from each account to its rows of the day, a day's
-- count reads that day's rows.
CREATE INDEX highlights_user_created ON highlights(user_id, created_at);
CREATE INDEX notes_user_created ON notes(user_id, created_at);
CREATE INDEX cards_user_created ON cards(user_id, created_at);
-- A pipeline job's `updated_at` is when its stage ended, once it has.
CREATE INDEX jobs_user_ended ON jobs(user_id, updated_at);
