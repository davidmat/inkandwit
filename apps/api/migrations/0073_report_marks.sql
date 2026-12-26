-- Where the pages shared with the admin are, for libraries in stores of their own (decision
-- 1153, #558). A share is a row of `reports` in its member's library, and the portal cannot ask
-- every store whether it holds one: a store that takes a share leaves a mark here, which says
-- whose it is and until when, and none of the member's words. The portal reads the share itself
-- from the store the mark names. A library in this database needs no mark.
CREATE TABLE report_marks (
  id TEXT PRIMARY KEY,                         -- the share's id, as in the library's `reports`
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL
);
CREATE INDEX report_marks_user ON report_marks(user_id);
CREATE INDEX report_marks_expires ON report_marks(expires_at);
