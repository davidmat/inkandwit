-- Milestone 19, criterion 9 (docs/accounts.md, decision 816): signing in with Google.
--
-- An identity is a way to sign in that somebody else vouches for. It is matched by the
-- provider's own id for the person (Google's `sub`), never by an e-mail address: addresses
-- change hands. `label` is the address Google showed for the account, kept only so that a member
-- with two Google accounts can tell which one opens the library: nothing is matched on it and no
-- mail is sent to it. An account has one identity per provider at most, and an identity opens
-- one account.
CREATE TABLE identities (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  provider TEXT NOT NULL CHECK (provider IN ('google')),
  subject TEXT NOT NULL,
  label TEXT,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  UNIQUE (provider, subject),
  UNIQUE (user_id, provider)
);

-- A round trip to Google that is under way: made when the browser leaves for Google, taken when
-- it comes back, and gone after ten minutes. `state_hash` is of the value Google hands back, and
-- `binder_hash` of a cookie that only the browser that began holds, so a round trip cannot be
-- finished in another browser. For a new account it holds the invite and the name that was
-- typed; for a member who adds Google or confirms with it, the account and the session that
-- asked.
CREATE TABLE sign_in_flows (
  state_hash TEXT PRIMARY KEY,
  binder_hash TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('sign-in', 'register', 'add', 'check')),
  nonce TEXT NOT NULL,
  verifier TEXT NOT NULL,
  invite_id TEXT,
  name TEXT,
  user_id TEXT,
  session_hash TEXT,
  -- After a sign-in: the hand-off the web app goes on to, as the page gave it.
  continue_to TEXT,
  -- A member who deleted their account signs in to keep it.
  keep_account INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sign_in_flows_expires ON sign_in_flows(expires_at);

-- When a round trip to Google began this session or last confirmed it, as `passkey_at` is for a
-- passkey that checked who was using it.
ALTER TABLE sessions ADD COLUMN google_at INTEGER;
