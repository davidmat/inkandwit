-- Errors nobody caught, in every Worker, counted by ten minutes (criterion 5 of milestone 21). Where it
-- happened and what kind it was, from the program's own names: never a message, an address or an id.
CREATE TABLE faults (
  worker TEXT NOT NULL,     -- such as `api`
  place TEXT NOT NULL,      -- what ran: `GET /items/:id`, `queue`, `cron`, `rpc save`
  kind TEXT NOT NULL,       -- the error's class, or how the run ended: `TypeError`, `exceededCpu`
  frame TEXT NOT NULL,      -- the function and line it came from; empty when not known
  slot INTEGER NOT NULL,    -- its first moment
  count INTEGER NOT NULL,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  release TEXT NOT NULL,    -- the version of the Worker the last one ran on
  PRIMARY KEY (worker, place, kind, frame, slot)
) WITHOUT ROWID;
CREATE INDEX faults_slot ON faults(slot);
