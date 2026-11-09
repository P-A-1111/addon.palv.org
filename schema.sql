-- ============================================================================
-- Cloudflare D1 Database Schema - prodpwh BitChord Addon Gateway
-- ============================================================================

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT,
  avatar TEXT,
  created_at INTEGER NOT NULL,
  last_active INTEGER NOT NULL,
  last_ip TEXT,
  country TEXT,
  os TEXT,
  client_type TEXT,
  requests INTEGER DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_users_last_active ON users(last_active);
CREATE INDEX IF NOT EXISTS idx_users_country ON users(country);
CREATE INDEX IF NOT EXISTS idx_users_os ON users(os);

CREATE TABLE IF NOT EXISTS user_activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  action TEXT NOT NULL,
  query_or_track TEXT,
  platform TEXT,
  latency_ms INTEGER DEFAULT 0,
  referrer TEXT,
  timestamp INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_activity_user_id ON user_activity(user_id);
CREATE INDEX IF NOT EXISTS idx_activity_timestamp ON user_activity(timestamp);
CREATE INDEX IF NOT EXISTS idx_activity_platform ON user_activity(platform);

CREATE TABLE IF NOT EXISTS bans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL, -- 'id' or 'ip'
  target TEXT NOT NULL UNIQUE,
  reason TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bans_target ON bans(target);

CREATE TABLE IF NOT EXISTS trending_tracks (
  track_id TEXT PRIMARY KEY,
  title TEXT,
  artist TEXT,
  direct_url TEXT NOT NULL,
  host_provider TEXT NOT NULL, -- 'fileditch' or 'nestrip'
  hits INTEGER DEFAULT 1,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_trending_expires_at ON trending_tracks(expires_at);

CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
