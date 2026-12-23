import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

const origin = 'https://yaoweihu.github.io';
const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Chicago' });
const pageSize = 50;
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

async function collect(request, { DB, IP_SECRET }) {
  const ip = request.headers.get('CF-Connecting-IP');
  if (!ip || !isIP(ip) || !request.headers.get('Content-Type')?.startsWith('text/plain')
      || Number(request.headers.get('Content-Length') ?? Infinity) > 1024) return empty(400);
  const path = await request.text();
  if (!/^\/(?!\/|viewer(?:\/|$))[^?#\s]*$/.test(path)) return empty(400);

  const now = Date.now();
  const day = calendar.format(now);
  const fingerprint = createHmac('sha256', IP_SECRET).update(ip).digest('hex');
  const { country, city } = request.cf || {};
  // D1 serializes the batch as one transaction. Check for today's IP before inserting.
  await DB.batch([
    DB.prepare('INSERT OR IGNORE INTO visitors VALUES (?)').bind(fingerprint),
    DB.prepare(`INSERT INTO daily VALUES (?, 1, 1)
      ON CONFLICT(day) DO UPDATE SET views = views + 1,
        visitors = visitors + (NOT EXISTS (SELECT 1 FROM visits WHERE day = ? AND ip = ?))`)
      .bind(day, day, ip),
    DB.prepare(`INSERT INTO visits (day, visited_at, ip, country, city, path)
      VALUES (?, ?, ?, ?, ?, ?)`).bind(day, now, ip, country || null, city || null, path),
  ]);
  return empty(204);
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

  const [totals, daily, visits] = await DB.batch([
    DB.prepare(`SELECT COALESCE(SUM(views), 0) AS views,
      (SELECT COUNT(*) FROM visitors) AS visitors FROM daily`),
    DB.prepare('SELECT * FROM daily WHERE day >= ? ORDER BY day').bind(start),
    DB.prepare(`SELECT id, visited_at, ip, country, city, path FROM visits
      WHERE day = ? AND id < ? ORDER BY id DESC LIMIT ?`).bind(day, before, pageSize + 1),
  ]);
  const rows = visits.results.slice(0, pageSize);
  return Response.json({
    totals: totals.results[0], daily: daily.results, today, start, day, rows,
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
    await DB.prepare('DELETE FROM visits WHERE day < ?')
      .bind(oldestDay(calendar.format(event.scheduledTime))).run();
  },
};
