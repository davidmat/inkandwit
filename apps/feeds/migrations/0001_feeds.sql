-- Feeds made from pages that have none (issue #154, decision 1012). Nothing here says who asked
-- for a feed: this Worker is never told.
CREATE TABLE feeds (
  id TEXT PRIMARY KEY,              -- random and long: the feed's address is not to be guessed
  page_url TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  recipe TEXT NOT NULL,             -- JSON FeedRecipe
  paused INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  changed_at INTEGER NOT NULL,      -- when what the feed serves last changed
  interval_ms INTEGER NOT NULL,     -- between two reads: shorter for a page that changes often
  next_run_at INTEGER NOT NULL,
  last_run_at INTEGER,
  last_found INTEGER,               -- entries the last read found on the page
  failures INTEGER NOT NULL DEFAULT 0,
  failing_since INTEGER,
  problem TEXT,                     -- a FeedProblem: why the last read failed
  own_feed TEXT,                    -- a feed of its own that the page names now
  etag TEXT,
  last_modified TEXT,
  last_read_at INTEGER              -- when anybody last read the feed
);
CREATE INDEX feeds_due ON feeds(next_run_at) WHERE paused = 0;

CREATE TABLE entries (
  feed_id TEXT NOT NULL REFERENCES feeds(id),
  url TEXT NOT NULL,                -- the entry's identity
  title TEXT NOT NULL,
  summary TEXT,
  published INTEGER NOT NULL,       -- the page's date, else when it was first seen; never changed
  shown INTEGER NOT NULL,           -- 1 when the page shows that date
  seen_at INTEGER NOT NULL,         -- when it was last on the page
  PRIMARY KEY (feed_id, url)
);
CREATE INDEX entries_newest ON entries(feed_id, published DESC);

-- robots.txt by origin, read at most once a day.
CREATE TABLE robots (
  origin TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  read_at INTEGER NOT NULL
);
