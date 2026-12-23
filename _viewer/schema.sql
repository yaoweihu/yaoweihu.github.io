-- Keep the existing daily page totals. The legacy visitors column is unused.
CREATE TABLE IF NOT EXISTS daily (
  day TEXT PRIMARY KEY,
  views INTEGER NOT NULL,
  visitors INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS visits (
  id INTEGER PRIMARY KEY,
  day TEXT NOT NULL,
  visited_at INTEGER NOT NULL,
  ip TEXT NOT NULL,
  country TEXT,
  city TEXT,
  path TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS visits_day ON visits(day);

-- Use separate digests for lifetime and short-lived geographic records.
CREATE TABLE IF NOT EXISTS browser_visitors (
  fingerprint TEXT PRIMARY KEY
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS browser_daily (
  day TEXT PRIMARY KEY,
  first_at INTEGER NOT NULL,
  visitors INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS browser_days (
  day TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  country TEXT,
  region TEXT,
  city TEXT,
  lat REAL,
  lng REAL,
  PRIMARY KEY(day, fingerprint)
) WITHOUT ROWID;
