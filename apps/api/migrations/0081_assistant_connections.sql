-- The assistants connected to an account (decision 1493, #809). The connector's Worker keeps the
-- grant itself in a store the API cannot reach; this is the account's side of it: a grant whose
-- row is gone or ended opens nothing, and the connector revokes it at its next call.
CREATE TABLE assistant_connections (
  id TEXT PRIMARY KEY,                         -- made by the connector; no token, nor part of one
  user_id TEXT NOT NULL REFERENCES users(id),
  client_name TEXT NOT NULL,                   -- as the assistant registered itself: a stranger's words
  connected_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,               -- to the hour; the day it connected until it calls
  ended_at INTEGER                             -- disconnected, by the member or with a way to sign in
);
CREATE INDEX assistant_connections_user ON assistant_connections(user_id);
CREATE INDEX assistant_connections_used ON assistant_connections(last_used_at);
