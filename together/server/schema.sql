CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  password TEXT, google_id TEXT UNIQUE, avatar TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS resets (
  hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS invites (
  code TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL
);
-- One row per person, so a person can only ever be in one couple.
CREATE TABLE IF NOT EXISTS couples (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  partner_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE, since INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, title TEXT NOT NULL, series TEXT, season INTEGER, episode INTEGER, genre TEXT,
  url TEXT, ext TEXT, size INTEGER NOT NULL DEFAULT 0, received INTEGER NOT NULL DEFAULT 0,
  duration REAL, has_poster INTEGER NOT NULL DEFAULT 0, has_hls INTEGER NOT NULL DEFAULT 0,
  original_ok INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, progress REAL NOT NULL DEFAULT 0,
  error TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS media_owner ON media(owner_id, created_at);
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, host_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  theme TEXT NOT NULL DEFAULT 'velvet', background TEXT,
  partner_control INTEGER NOT NULL DEFAULT 1, partner_share INTEGER NOT NULL DEFAULT 1,
  playback TEXT NOT NULL, created_at INTEGER NOT NULL, ended_at INTEGER
);
CREATE TABLE IF NOT EXISTS room_members (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  removed INTEGER NOT NULL DEFAULT 0, last_read TEXT, joined_at INTEGER NOT NULL, PRIMARY KEY (room_id, user_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, body TEXT NOT NULL, reactions TEXT NOT NULL DEFAULT '{}', at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_room ON messages(room_id, at);
CREATE TABLE IF NOT EXISTS favourites (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE, PRIMARY KEY (user_id, media_id)
);
CREATE TABLE IF NOT EXISTS watchlist (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
-- item is the media id, or 'screen' for time spent on a shared screen.
CREATE TABLE IF NOT EXISTS history (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, room_id TEXT NOT NULL, item TEXT NOT NULL,
  title TEXT NOT NULL, genre TEXT, duration REAL, position REAL NOT NULL DEFAULT 0,
  seconds REAL NOT NULL DEFAULT 0, together REAL NOT NULL DEFAULT 0, partner_id TEXT, at INTEGER NOT NULL,
  PRIMARY KEY (user_id, room_id, item)
);
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL, room_id TEXT, seen INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL
);
-- Phones and browsers that asked for notifications.
CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, p256dh TEXT NOT NULL, auth TEXT NOT NULL
);
