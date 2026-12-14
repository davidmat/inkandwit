-- Decisions 641 to 643: X posts read through the official X API, kept once for every member.
-- Not per user on purpose: a post is fetched (and paid for) once, whoever saves it. Each member's
-- item still keeps its own snapshot and content, made from this.
CREATE TABLE x_captures (
  post_id TEXT PRIMARY KEY,            -- the post whose address was saved first
  thread TEXT,                         -- JSON: the thread as XPostData[] (the extension's shape); NULL once removed
  post_ids TEXT NOT NULL,              -- JSON array: the thread's own post IDs (a save of any of them reuses this)
  all_ids TEXT NOT NULL,               -- JSON array: post_ids plus quoted posts, for the compliance check
  fetched_at INTEGER NOT NULL,
  checked_at INTEGER,                  -- the last compliance job that covered it
  removed_at INTEGER                   -- X reported a post in it deleted, protected or withheld
);

-- X's batch compliance jobs (decision 643): one a day, started and collected by the cron step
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
