-- Keep the existing daily page totals. The legacy visitors column is unused.
CREATE TABLE IF NOT EXISTS daily (
  day TEXT PRIMARY KEY,
  views INTEGER NOT NULL,
  visitors INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

-- Read-only source for the previous page-level counter, expires after seven days.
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

CREATE TABLE IF NOT EXISTS visit_sessions (
  id INTEGER PRIMARY KEY,
  day TEXT NOT NULL,
  visited_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  browser TEXT,
  ip TEXT NOT NULL,
  country TEXT,
  city TEXT,
  views INTEGER NOT NULL,
  legacy_id INTEGER UNIQUE
);
CREATE INDEX IF NOT EXISTS sessions_day ON visit_sessions(day);
CREATE INDEX IF NOT EXISTS sessions_browser ON visit_sessions(browser, last_seen);

-- Legacy page rows have no browser ID. Estimate sessions from consecutive IP activity.
WITH gaps AS (
  SELECT id, ip, visited_at, visited_at - LAG(visited_at) OVER (
    PARTITION BY ip ORDER BY visited_at, id
  ) AS gap FROM visits
), grouped AS (
  SELECT *, SUM(CASE WHEN gap >= 1800000 THEN 1 ELSE 0 END) OVER (
    PARTITION BY ip ORDER BY visited_at, id
  ) AS group_id FROM gaps
), sessions AS (
  SELECT MIN(id) AS first_id, MIN(visited_at) AS started, MAX(visited_at) AS ended, COUNT(*) AS views
  FROM grouped GROUP BY ip, group_id
)
INSERT INTO visit_sessions (day, visited_at, last_seen, ip, country, city, views, legacy_id)
SELECT v.day, s.started, s.ended, v.ip, v.country, v.city, s.views, s.first_id
FROM sessions s JOIN visits v ON v.id = s.first_id WHERE 1
ORDER BY s.started, s.first_id
ON CONFLICT(legacy_id) DO UPDATE SET
  last_seen = MAX(visit_sessions.last_seen, excluded.last_seen),
  views = MAX(visit_sessions.views, excluded.views);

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

-- One starting location per visit, including visits without a browser ID.
-- estimated: 0 = network, 1 = city centre, 2 = ambiguous city name.
CREATE TABLE IF NOT EXISTS session_places (
  id INTEGER PRIMARY KEY REFERENCES visit_sessions(id) ON DELETE CASCADE,
  region TEXT NOT NULL,
  lat REAL,
  lng REAL,
  estimated INTEGER NOT NULL DEFAULT 0
);

-- Reuse known city positions when upgrading older, regionless records.
INSERT OR IGNORE INTO session_places (id, region, lat, lng, estimated)
SELECT s.id, MIN(b.region), ROUND(AVG(b.lat), 1), ROUND(AVG(b.lng), 1), 1
FROM visit_sessions s JOIN browser_days b ON b.country = s.country AND b.city = s.city
WHERE b.lat IS NOT NULL AND b.region IS NOT NULL AND s.id NOT IN (SELECT id FROM session_places)
GROUP BY s.id HAVING COUNT(DISTINCT b.region) = 1;

-- Expired visits contribute only to an undated, anonymous city total.
CREATE TABLE IF NOT EXISTS archived_city_visits (
  country TEXT NOT NULL,
  region TEXT NOT NULL,
  city TEXT NOT NULL,
  lat REAL,
  lng REAL,
  estimated INTEGER NOT NULL,
  visits INTEGER NOT NULL,
  PRIMARY KEY(country, region, city)
) WITHOUT ROWID;

CREATE VIEW IF NOT EXISTS daily_city_visits AS
SELECT s.day, COALESCE(s.country, '') AS country, COALESCE(p.region, '') AS region, s.city,
  ROUND(AVG(p.lat), 1) AS lat, ROUND(AVG(p.lng), 1) AS lng,
  COALESCE(MAX(p.estimated), 0) AS estimated, COUNT(*) AS visits
FROM visit_sessions s LEFT JOIN session_places p ON p.id = s.id
WHERE s.city IS NOT NULL AND s.city != ''
GROUP BY s.day, COALESCE(s.country, ''), COALESCE(p.region, ''), s.city;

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
