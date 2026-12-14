-- Decisions 666 to 668: X posts read through the official X API, kept once for every member.
-- Not per user on purpose: a post is fetched (and paid for) once, whoever saves it. Each member's
-- item still keeps its own snapshot and content, made from this.
CREATE TABLE x_captures (
  post_id TEXT PRIMARY KEY,            -- the post whose address was saved first
  thread TEXT,                         -- JSON: the thread as XPostData[] (the extension's shape); NULL once removed
  post_ids TEXT NOT NULL,              -- JSON array: the thread's own post IDs (a save of any of them reuses this)
  all_ids TEXT NOT NULL,               -- JSON array: post_ids plus quoted posts, for the compliance check
  fetched_at INTEGER NOT NULL,
  checked_at INTEGER,                  -- the last compliance job that covered it
  removed_at INTEGER                   -- X reported a post in it deleted, protected, deactivated or suspended
);

-- Which capture holds a post: a save looks a post up here by its primary key, instead of reading
-- every capture's post_ids.
CREATE TABLE x_capture_posts (
  post_id TEXT PRIMARY KEY,
  capture_id TEXT NOT NULL REFERENCES x_captures(post_id)
);

-- A save reading a post from X claims it first, so a second save of the same post close behind
-- waits for the first one's capture instead of paying for it again. Deleted when the read ends.
CREATE TABLE x_capture_claims (
  post_id TEXT PRIMARY KEY,
  token TEXT NOT NULL,                 -- the claiming save's own, so it releases only its claim
  claimed_at INTEGER NOT NULL
);

-- Posts read from X each UTC day, every member together, against the daily limit (decision 667).
CREATE TABLE x_reads (
  day TEXT PRIMARY KEY,                -- YYYY-MM-DD, UTC (X bills by UTC day)
  posts INTEGER NOT NULL
);

-- X's batch compliance jobs (decision 668): one every six hours, started and collected by the cron step
-- `x-compliance` across runs.
CREATE TABLE x_compliance_jobs (
  id TEXT PRIMARY KEY,                 -- X's job ID
  status TEXT NOT NULL CHECK (status IN ('uploaded', 'done', 'failed')),
  download_url TEXT NOT NULL,
  post_count INTEGER NOT NULL,
  removed INTEGER,                     -- captures removed when it was applied
  error TEXT,
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);
