-- Migration 0002: a robots.txt goes after its day, and the one read longest ago makes way when
-- there are too many (issue #823, decision 1514): both look for the oldest.
CREATE INDEX robots_read ON robots(read_at);
