-- What a Chat answer says about itself (decisions 1813, 1816 and 1817): why it was not written, in
-- a sentence of the app's; whether it stopped at its length limit; and the web pages its outside
-- part refers to, as JSON. And which connection an outside assistant asked through, since two can
-- share a name.
ALTER TABLE chat_messages ADD COLUMN failure TEXT;
ALTER TABLE chat_messages ADD COLUMN cut INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chat_messages ADD COLUMN outside_sources TEXT NOT NULL DEFAULT '[]';
ALTER TABLE chat_messages ADD COLUMN author_client TEXT;

-- The changes one run made, which its Chat answer lists (decision 1818).
CREATE INDEX activities_run ON activities (user_id, run_id) WHERE run_id IS NOT NULL;
