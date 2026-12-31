-- The family-claims database (auth.mjs, claim()). Safe to run again. Made and filled with every known device on 2026-12-30.
--   npx wrangler d1 execute family-claims --remote --file claims.sql
-- A new database must also get a 'cred:<id>' row for each device already in FAMILY_AUTH, before the Workers use it.
-- Deploy every Worker that has auth.mjs together: an older one doesn't look here before adding a device.
CREATE TABLE IF NOT EXISTS claims (name TEXT PRIMARY KEY, at TEXT NOT NULL);
