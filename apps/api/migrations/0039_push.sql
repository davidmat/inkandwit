-- Epic #131, part 6 (decisions 489 and 490): the devices that receive the Bulletin's pushes, and
-- when each user was last sent one (at most one a day).
CREATE TABLE push_devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  time_zone TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_push_at INTEGER
);
CREATE INDEX push_devices_user ON push_devices (user_id);

CREATE TABLE push_sends (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  last_push_at INTEGER,
  -- The newest card the last push told of: a push needs a card newer than this.
  last_card_at INTEGER
);
