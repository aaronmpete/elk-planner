-- D1 database "bgp-accounts" (binding DB). Applied once; re-running is safe.
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT, google_sub TEXT UNIQUE, created INTEGER NOT NULL, last_login INTEGER, reminders INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS login_links (token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, next TEXT);
CREATE TABLE IF NOT EXISTS user_data (user_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY (user_id, key));
CREATE TABLE IF NOT EXISTS reminders_sent (user_id TEXT NOT NULL, item TEXT NOT NULL, kind TEXT NOT NULL, sent INTEGER NOT NULL, PRIMARY KEY (user_id, item, kind));
-- Flyway Forecast: one weather snapshot per day (the hourly pull overwrites today's row)
CREATE TABLE IF NOT EXISTS flyway_snapshots (day TEXT PRIMARY KEY, json TEXT NOT NULL, generated INTEGER NOT NULL);
-- Flyway Forecast data matrix: every reading from every source, one row per area, day, source and metric
CREATE TABLE IF NOT EXISTS flyway_obs (area TEXT NOT NULL, day TEXT NOT NULL, source TEXT NOT NULL, metric TEXT NOT NULL, value REAL, note TEXT, updated INTEGER NOT NULL, PRIMARY KEY (area, day, source, metric));
CREATE INDEX IF NOT EXISTS flyway_obs_metric ON flyway_obs(metric, day);
-- latest per-area readings for each live feed (water, alerts, birds), served with /api/flyway
CREATE TABLE IF NOT EXISTS flyway_feeds (feed TEXT PRIMARY KEY, json TEXT NOT NULL, updated INTEGER NOT NULL);
