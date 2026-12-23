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

-- No location is stored alongside a permanent browser ID.
CREATE TABLE IF NOT EXISTS mapped_browsers (
  fingerprint TEXT PRIMARY KEY
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS city_totals (
  country TEXT NOT NULL,
  region TEXT NOT NULL,
  city TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  visitors INTEGER NOT NULL,
  PRIMARY KEY(country, region, city, lat, lng)
) WITHOUT ROWID;

-- Backfill the earliest known position once per browser. Safe on redeploy.
WITH ranked AS (
  SELECT country, region, city, lat, lng,
    ROW_NUMBER() OVER (PARTITION BY fingerprint ORDER BY day) AS position
  FROM browser_days b
  WHERE lat IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM mapped_browsers m WHERE m.fingerprint = b.fingerprint
  )
)
INSERT INTO city_totals
SELECT COALESCE(country,''), COALESCE(region,''), COALESCE(city,''), lat, lng, COUNT(*)
FROM ranked WHERE position = 1 GROUP BY 1, 2, 3, 4, 5
ON CONFLICT DO UPDATE SET visitors = visitors + excluded.visitors;
INSERT OR IGNORE INTO mapped_browsers
SELECT fingerprint FROM browser_days WHERE lat IS NOT NULL;
