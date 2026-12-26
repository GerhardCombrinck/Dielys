-- An iPhone's push token beside an Android one (ADR 0023).
--
-- `service` says which push service issued the token in a device's row. Every
-- row written before this migration is an Android one, which is what the
-- default says.
--
-- The token itself stays in `fcm_token`, whichever service issued it. The
-- column's name is now too narrow, but renaming a column takes two releases
-- (G1) and would change nothing a person can see. The storage code calls it
-- `token`.
ALTER TABLE devices ADD COLUMN service TEXT NOT NULL DEFAULT 'fcm';

-- Which of Apple's two push services issued the token: 'production' or
-- 'sandbox'. Null for an Android row. A token only works on its own service.
ALTER TABLE devices ADD COLUMN apns_environment TEXT;

-- The token this server signs in to Apple with. Apple refuses a sender that
-- presents a new one more often than every twenty minutes, and a Durable
-- Object forgets what it held in memory between writes, so the minted token is
-- kept here and reused (ADR 0023). One row at most. It is a credential and is
-- never logged (D4); it stops working an hour after `issued_at` on its own.
CREATE TABLE IF NOT EXISTS apns_provider_token (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  -- The key it was signed with, so a rotated key is never served a stale token.
  key_id TEXT NOT NULL,
  token TEXT NOT NULL,
  -- Milliseconds since the epoch, as the Worker's clock had it.
  issued_at INTEGER NOT NULL
);

INSERT INTO _migrations (version) VALUES (17);
