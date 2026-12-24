-- When this account was last given a real password (ADR 0019).
--
-- `password_hash` cannot say whether an account has a password: an account
-- made by an emailed link or code is given a hash of random bytes nobody kept
-- (ADR 0005), which looks like any other hash. Settings needs to know, to
-- offer "set a password" or "change your password" and to decide whether the
-- current one must be typed first.
--
-- Null means "none that we know of": every account made by link or code, and
-- every row that existed before this migration, including the few whose
-- password is real. Login does not read this column — a random hash fails on
-- its own — so those keep signing in; they are only offered "set" rather than
-- "change".
ALTER TABLE users ADD COLUMN password_set_at TEXT;

INSERT INTO _migrations (version) VALUES (16);
