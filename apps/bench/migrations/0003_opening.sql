-- Which opening of the bench a session came from, as the API knows it (decision 1494): the API says
-- no for one it has ended, when the admin removed a way to sign in. Empty for a session from before.
ALTER TABLE sessions ADD COLUMN opening TEXT;
