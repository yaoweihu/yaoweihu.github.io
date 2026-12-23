import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

const origin = 'https://yaoweihu.github.io';
const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Chicago' });
const pageSize = 10;
const sessionTimeout = 30 * 60 * 1000;
const headers = {
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization',
  'Cache-Control': 'no-store',
};

function oldestDay(today) {
  // Subtract calendar days, including when a daylight saving transition occurs.
  const date = new Date(today);
  date.setUTCDate(date.getUTCDate() - 6);
  return date.toISOString().slice(0, 10);
}

function empty(status) {
  return new Response(null, { status, headers });
}

function coordinate(value, limit) {
  if (value == null || String(value).trim() === '') return null;
  const number = Number(value);
  return Math.abs(number) <= limit ? Math.round(number * 10) / 10 : null;
}

async function collect(request, { DB, IP_SECRET }) {
  const ip = request.headers.get('CF-Connecting-IP');
  if (!ip || !isIP(ip) || !request.headers.get('Content-Type')?.startsWith('text/plain')
      || Number(request.headers.get('Content-Length') ?? Infinity) > 1024) return empty(400);
  // Accept paths from cached scripts but never save them in the new session records.
  const body = await request.text();
  let path = body, visitor;
  if (body.startsWith('{')) {
    try {
      ({ path, visitor } = JSON.parse(body));
    } catch {
      return empty(400);
    }
    if (typeof visitor !== 'string' ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(visitor)) return empty(400);
  }
  if (path !== undefined && (typeof path !== 'string' ||
      !/^\/(?!\/|viewer(?:\/|$))[^?#\s]*$/.test(path))) return empty(400);

  const now = Date.now();
  const day = calendar.format(now);
  const { country, region, city, latitude, longitude } = request.cf || {};
  const lat = coordinate(latitude, 90);
  const lng = coordinate(longitude, 180);
  const located = lat !== null && lng !== null;
  const digest = scope => createHmac('sha256', IP_SECRET).update(scope + ':' + visitor).digest('hex');
  const browser = visitor ? digest('session') : null;
  const cutoff = now - sessionTimeout;
  // These statements run together in a single D1 transaction. Preserve the initial
  // IP and location even if the browser changes networks during this visit.
  const writes = [
    DB.prepare(`INSERT INTO daily (day, views, visitors) VALUES (?, 1, 0)
      ON CONFLICT(day) DO UPDATE SET views = views + 1`).bind(day),
    DB.prepare(`UPDATE visit_sessions SET last_seen = MAX(last_seen, ?), views = views + 1
      WHERE browser IS ? AND (browser IS NOT NULL OR ip = ?) AND last_seen > ?`)
      .bind(now, browser, ip, cutoff),
    DB.prepare(`INSERT INTO visit_sessions (day, visited_at, last_seen, browser, ip, country, city, views)
      SELECT ?, ?, ?, ?, ?, ?, ?, 1 WHERE NOT EXISTS (
        SELECT 1 FROM visit_sessions
        WHERE browser IS ? AND (browser IS NOT NULL OR ip = ?) AND last_seen > ?
      )`).bind(day, now, now, browser, ip, country || null, city || null, browser, ip, cutoff),
  ];
  if (city) {
    writes.push(DB.prepare(`INSERT OR IGNORE INTO session_places (id, region, lat, lng)
      SELECT id, ?, ?, ? FROM visit_sessions
      WHERE browser IS ? AND ip = ? AND visited_at = ? AND city = ?`)
      .bind(region || '', located ? lat : null, located ? lng : null, browser, ip, now, city));
  }
  if (visitor) {
    const mapId = digest('map');
    // D1 executes this batch atomically, including the check before inserting today's browser.
    writes.push(
      DB.prepare('INSERT OR IGNORE INTO browser_visitors VALUES (?)').bind(digest('lifetime')),
      DB.prepare(`INSERT INTO browser_daily VALUES (?, ?, 1)
        ON CONFLICT(day) DO UPDATE SET visitors = visitors + (NOT EXISTS
          (SELECT 1 FROM browser_days WHERE day = ? AND fingerprint = ?))`).bind(day, now, day, mapId),
      DB.prepare(`INSERT INTO browser_days (day, fingerprint, country, region, city, lat, lng)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(day, fingerprint) DO UPDATE SET
        country = excluded.country, region = excluded.region, city = excluded.city,
        lat = excluded.lat, lng = excluded.lng
        WHERE browser_days.lat IS NULL AND excluded.lat IS NOT NULL`)
        .bind(day, mapId, country || null, region || null, city || null,
          located ? lat : null, located ? lng : null),
    );
    if (located) {
      // Record a browser's first known city only. Its membership survives weekly cleanup.
      writes.push(
        DB.prepare(`INSERT INTO city_totals
          SELECT ?, ?, ?, ?, ?, 1 WHERE NOT EXISTS (
            SELECT 1 FROM mapped_browsers WHERE fingerprint = ?
          ) ON CONFLICT DO UPDATE SET visitors = visitors + 1`)
          .bind(country || '', region || '', city || '', lat, lng, mapId),
        DB.prepare('INSERT OR IGNORE INTO mapped_browsers VALUES (?)').bind(mapId),
      );
    }
  }
  await DB.batch(writes);
  return empty(204);
}

// First mappable day per browser in this window. Only grouped locations leave D1.
function locations(DB, start, end) {
  return DB.prepare(`WITH ranked AS (
    SELECT country, region, city, lat, lng,
      ROW_NUMBER() OVER (PARTITION BY fingerprint ORDER BY lat IS NULL, day) AS position
    FROM browser_days WHERE day BETWEEN ? AND ?
  ) SELECT country, region, city, ROUND(AVG(lat), 1) AS lat, ROUND(AVG(lng), 1) AS lng,
      COUNT(*) AS visitors FROM ranked WHERE position = 1
    GROUP BY country, region, city, lat IS NULL, CASE WHEN city IS NULL THEN lat END,
      CASE WHEN city IS NULL THEN lng END
    ORDER BY visitors DESC, country, city`).bind(start, end);
}

// Merge visits into city pins without treating a session as a unique browser.
// A regionless historical name can match a known region only if it is unambiguous.
function mergeCities(browsers, visits) {
  const regions = new Map();
  const cityKey = p => JSON.stringify([p.country || '', p.city]);
  for (const p of [...browsers, ...visits]) {
    if (!p.city || !p.region) continue;
    const key = cityKey(p);
    if (!regions.has(key)) regions.set(key, p.region);
    else if (regions.get(key) !== p.region) regions.set(key, '');
  }
  const cities = new Map();
  for (const p of [...browsers, ...visits]) {
    const region = p.region || (p.city && regions.get(cityKey(p))) || '';
    const key = p.city ? JSON.stringify([cityKey(p), region]) : p;
    if (!cities.has(key)) cities.set(key, {
      country: p.country, region: region || null, city: p.city,
      lat: null, lng: null, visitors: 0, visits: 0,
    });
    const point = cities.get(key);
    point.visitors += p.visitors || 0;
    point.visits += p.visits || 0;
    if (p.lat != null && (point.lat == null || (point.estimated || 0) > (p.estimated || 0))) {
      point.lat = p.lat;
      point.lng = p.lng;
      point.estimated = p.estimated || 0;
    }
  }
  return [...cities.values()].sort((a, b) => b.visitors - a.visitors || b.visits - a.visits);
}

async function report(request, { DB, VIEWER_TOKEN, STATS_LIMIT }, params) {
  const ip = request.headers.get('CF-Connecting-IP');
  if (!ip || !(await STATS_LIMIT.limit({ key: ip })).success) return empty(429);
  const encoder = new TextEncoder();
  const actual = encoder.encode(request.headers.get('Authorization') || '');
  const expected = encoder.encode('Bearer ' + VIEWER_TOKEN);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return empty(401);

  const today = calendar.format(Date.now());
  const start = oldestDay(today);
  const day = params.get('day') || today;
  const before = Number(params.get('before') ?? Number.MAX_SAFE_INTEGER);
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || day < start || day > today
      || !Number.isSafeInteger(before) || before <= 0) return empty(400);

  const [totals, daily, visits, weekMap, dayMap, tracking, allMap, sessionCount, cities, archive] = await DB.batch([
    DB.prepare(`SELECT COALESCE(SUM(views), 0) AS views,
      (SELECT COUNT(*) FROM browser_visitors) AS visitors FROM daily`),
    DB.prepare(`SELECT d.day, d.views, COALESCE(b.visitors, 0) AS visitors FROM daily d
      LEFT JOIN browser_daily b ON b.day = d.day WHERE d.day >= ? ORDER BY d.day`).bind(start),
    DB.prepare(`SELECT id, visited_at, ip, country, city, views FROM visit_sessions
      WHERE day = ? AND id < ? ORDER BY id DESC LIMIT ?`).bind(day, before, pageSize + 1),
    locations(DB, start, today),
    locations(DB, day, day),
    DB.prepare('SELECT MIN(first_at) AS started FROM browser_daily'),
    DB.prepare(`SELECT country, region, city,
      ROUND(SUM(lat * visitors) / SUM(visitors), 1) AS lat,
      ROUND(SUM(lng * visitors) / SUM(visitors), 1) AS lng, SUM(visitors) AS visitors
      FROM city_totals GROUP BY country, region, city,
        CASE WHEN city = '' THEN lat END, CASE WHEN city = '' THEN lng END
      ORDER BY visitors DESC, country, city`),
    DB.prepare('SELECT COUNT(*) AS visits FROM visit_sessions WHERE day = ?').bind(day),
    DB.prepare('SELECT * FROM daily_city_visits'),
    DB.prepare('SELECT * FROM archived_city_visits'),
  ]);
  const all = allMap.results;
  const missing = totals.results[0].visitors - all.reduce((n, place) => n + place.visitors, 0);
  if (missing > 0) all.push({ country: null, region: null, city: null, lat: null, lng: null, visitors: missing });
  const rows = visits.results.slice(0, pageSize);
  return Response.json({
    totals: totals.results[0], daily: daily.results, today, start, day, rows, pageSize,
    visitCount: sessionCount.results[0].visits,
    locations: {
      all: mergeCities(all, [...cities.results, ...archive.results]),
      week: mergeCities(weekMap.results, cities.results.filter(p => p.day >= start && p.day <= today)),
      day: mergeCities(dayMap.results, cities.results.filter(p => p.day === day)),
    },
    visitorStart: tracking.results[0].started,
    next: visits.results.length > pageSize ? rows.at(-1).id : null,
  }, { headers });
}

export default {
  async fetch(request, env) {
    if (request.headers.get('Origin') !== origin) return empty(403);
    if (request.method === 'OPTIONS') return empty(204);
    if (!(env.VIEWER_TOKEN?.length >= 32 && env.IP_SECRET?.length >= 32)) return empty(503);
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === '/visit' && request.method === 'POST') return collect(request, env);
    if (pathname === '/stats' && request.method === 'GET') return report(request, env, searchParams);
    return empty(404);
  },

  async scheduled(event, { DB }) {
    const start = oldestDay(calendar.format(event.scheduledTime));
    await DB.batch([
      DB.prepare(`INSERT INTO archived_city_visits (country, region, city, lat, lng, estimated, visits)
        SELECT country, region, city, lat, lng, estimated, visits FROM daily_city_visits WHERE day < ?
        ON CONFLICT(country, region, city) DO UPDATE SET
          visits = visits + excluded.visits,
          lat = COALESCE(excluded.lat, lat), lng = COALESCE(excluded.lng, lng),
          estimated = CASE WHEN excluded.lat IS NULL THEN estimated ELSE excluded.estimated END`).bind(start),
      DB.prepare('DELETE FROM session_places WHERE id IN (SELECT id FROM visit_sessions WHERE day < ?)').bind(start),
      DB.prepare('DELETE FROM visits WHERE day < ?').bind(start),
      DB.prepare('DELETE FROM visit_sessions WHERE day < ?').bind(start),
      DB.prepare('DELETE FROM browser_days WHERE day < ?').bind(start),
    ]);
  },
};
