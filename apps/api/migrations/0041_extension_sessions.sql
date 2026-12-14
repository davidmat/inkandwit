-- Decision 507: the Chrome extension has no host permission, so the browser no longer sends it the
-- web app's session cookie. It holds a session of its own, sent as a bearer token.
-- `client` says who holds a session: 'web' (the cookie) or 'extension' (the bearer token). A
-- session works only the way its client sends it.
ALTER TABLE sessions ADD COLUMN client TEXT NOT NULL DEFAULT 'web';

-- The one-time code the sign-in hand-off gives the extension's page, kept only as its SHA-256.
-- It can be exchanged once, within two minutes, and only from the extension it was made for.
CREATE TABLE extension_sign_ins (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  origin TEXT NOT NULL,                 -- chrome-extension://<id>
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX extension_sign_ins_expires ON extension_sign_ins(expires_at);
