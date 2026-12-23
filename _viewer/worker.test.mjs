import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from './worker.mjs';
import { viewerToken } from '../assets/js/viewer-password.js';

const first = '12345678-abcd-4567-8123-123456789abc';
const second = '87654321-abcd-4567-8123-123456789abc';
const chicago = { country: 'US', city: 'Chicago', region: 'Illinois', latitude: '41.881', longitude: '-87.62' };

function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('schema.sql', import.meta.url), 'utf8'));
  // Run the Worker's prepared statements with SQLite, using D1's result shape.
  const DB = {
    prepare(sql) {
      const statement = db.prepare(sql);
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        run() { return { results: statement.all(...args) }; },
      };
    },
    batch(batch) { return batch.map(query => query.run()); },
  };
  const env = { DB, IP_SECRET: 'i'.repeat(64), VIEWER_TOKEN: 'v'.repeat(64),
    STATS_LIMIT: { limit: async () => ({ success: true }) } };
  const origin = 'https://yaoweihu.github.io';
  function request(path, headers = {}, body, location) {
    const req = new Request('https://example.org' + path, {
      method: body ? 'POST' : 'GET', headers: { origin, 'CF-Connecting-IP': '192.0.2.1', ...headers }, body,
    });
    req.cf = location;
    return worker.fetch(req, env);
  }
  function visit(ip = '192.0.2.1', path = '/', visitor = first, location = chicago) {
    const body = visitor === null ? path : JSON.stringify(path ? { path, visitor } : { visitor });
    return request('/visit', { 'CF-Connecting-IP': ip, 'Content-Length': Buffer.byteLength(body) }, body, location);
  }
  const stats = (query = '') => request('/stats' + query, { Authorization: 'Bearer ' + env.VIEWER_TOKEN });
  return { db, env, request, visit, stats };
}

test('password login preserves Unicode punctuation and limits repeated attempts', async () => {
  const { request, stats, env, visit } = setup();
  env.VIEWER_TOKEN = await viewerToken('Sample password！');
  const other = await viewerToken('Sample password!');
  assert.equal((await request('/stats', { Authorization: 'Bearer ' + other })).status, 401);
  assert.equal((await stats()).status, 200);
  env.STATS_LIMIT.limit = async () => ({ success: false });
  assert.equal((await stats()).status, 429);
  assert.equal((await visit()).status, 204);
});

test('rejects unauthorized reads, invalid visits and missing configuration', async () => {
  const { request, visit, stats, env } = setup();
  assert.equal((await request('/stats')).status, 401);
  assert.equal((await request('/stats', { Authorization: 'Bearer ' + 'x'.repeat(64) })).status, 401);
  assert.equal((await request('/visit', { origin: 'https://example.org' }, '/')).status, 403);
  assert.equal((await visit('192.0.2.5', '/viewer/')).status, 400);
  assert.equal((await visit('192.0.2.5', '/?private')).status, 400);
  assert.equal((await visit('invalid')).status, 400);
  assert.equal((await (await stats()).json()).totals.views, 0);
  delete env.IP_SECRET;
  assert.equal((await visit()).status, 503);
});

test('Chicago midnight, repeated visits, DST, seven-day expiry and all-time counts', async t => {
  const { db, env, visit, stats } = setup();
  let current = Date.parse('2026-03-08T05:59:59Z');
  t.mock.method(Date, 'now', () => current);
  await visit();
  current += 1000;
  await visit();
  await visit('192.0.2.1', '/cv/');
  await visit('2001:db8::1', '/', second);
  const data = await (await stats()).json();
  assert.deepEqual(data.totals, { views: 4, visitors: 2 });
  assert.deepEqual(data.daily, [
    { day: '2026-03-07', views: 1, visitors: 1 },
    { day: '2026-03-08', views: 3, visitors: 2 },
  ]);
  assert.equal(data.rows[0].city, 'Chicago');
  assert.equal(data.visitCount, 1);
  const yesterday = await (await stats('?day=2026-03-07')).json();
  assert.equal(yesterday.rows[0].views, 3);
  assert.equal(yesterday.rows[0].path, undefined);
  current = Date.parse('2026-03-14T05:00:00Z');
  assert.equal((await stats('?day=2026-03-07')).status, 400);
  await worker.scheduled({ scheduledTime: current }, env);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM visit_sessions').get().n, 1);
  assert.equal((await (await stats('?day=2026-03-08')).json()).rows.length, 1);
  current += 86400000;
  await worker.scheduled({ scheduledTime: current }, env);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM visit_sessions').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM browser_days').get().n, 0);
  assert.equal((await (await stats()).json()).locations.week.length, 0);
  await visit('192.0.2.2', '/', first, { city: 'Paris', latitude: 48.9, longitude: 2.3 });
  const later = await (await stats()).json();
  assert.deepEqual(later.totals, { views: 5, visitors: 2 });
  assert.deepEqual(later.locations.all.filter(p => p.visitors), data.locations.week);
  assert.equal(later.locations.all[1].city, 'Paris');
  assert.equal(later.locations.all[1].visitors, 0);
  assert.equal(later.locations.all[1].visits, 1);
  assert.equal(later.locations.week[0].city, 'Paris');
});

test('paging does not duplicate rows when another view arrives', async () => {
  const { visit, stats } = setup();
  for (let i = 0; i < 21; i++) await visit('192.0.2.1', '/', crypto.randomUUID());
  const first = await (await stats()).json();
  assert.equal(first.visitCount, 21);
  assert.equal(first.rows.length, 10);
  assert.equal(first.pageSize, 10);
  await visit();
  const middle = await (await stats('?before=' + first.next)).json();
  assert.equal(middle.rows.length, 10);
  assert.equal(middle.rows[0].id, 11);
  const last = await (await stats('?before=' + middle.next)).json();
  assert.deepEqual(last.rows.map(r => r.id), [1]);
  assert.equal(last.next, null);
  const previous = await (await stats('?before=' + (first.rows[0].id + 1))).json();
  assert.deepEqual(previous.rows, first.rows);
});

test('changing IP does not split a browser, shared IP does not merge browsers', async () => {
  const { visit, stats } = setup();
  await visit();
  await visit('2001:db8::1', '/cv/');
  await visit('2001:db8::2');
  await visit('2001:db8::2', '/', second);
  const data = await (await stats()).json();
  assert.deepEqual(data.totals, { views: 4, visitors: 2 });
  assert.equal(data.daily[0].visitors, 2);
  assert.deepEqual(data.locations.week, [
    { city: 'Chicago', region: 'Illinois', country: 'US', lat: 41.9, lng: -87.6, visitors: 2, visits: 2, estimated: 0 },
  ]);
  assert.equal(data.visitCount, 2);
  assert.deepEqual(data.rows.map(r => [r.ip, r.views]), [['2001:db8::2', 1], ['192.0.2.1', 3]]);
  assert(!JSON.stringify(data).includes(first));
  assert(!JSON.stringify(data).includes('fingerprint'));
});

test('weekly map counts once across days, uses first available location and reports missing coordinates', async t => {
  const { visit, stats } = setup();
  let now = Date.parse('2026-12-22T18:00:00Z');
  t.mock.method(Date, 'now', () => now);
  await visit('192.0.2.5', '/', first, {});
  await visit();
  now += 86400000;
  await visit('192.0.2.7', '/', first, { city: 'Tokyo', country: 'JP', latitude: '35.68', longitude: '139.7' });
  await visit('192.0.2.7', '/', second, { latitude: '', longitude: '10' });
  const data = await (await stats()).json();
  assert.deepEqual(data.daily.map(d => d.visitors), [1, 2]);
  assert.equal(data.visitorStart, now - 86400000);
  assert.deepEqual(data.locations.week.map(p => p.city), [null, 'Chicago', 'Tokyo']);
  assert.deepEqual(data.locations.day.map(p => p.city), ['Tokyo', null]);
  assert.deepEqual(data.locations.all.map(p => p.city), ['Chicago', null, 'Tokyo']);
  assert.equal(data.locations.week[0].lat, null);
  assert.equal(data.locations.week[0].lng, null);
  assert.equal((await (await stats('?day=2026-12-22')).json()).locations.day.length, 1);
});

test('all-time map backfills once on upgrade and keeps the first available location', async () => {
  const { db, stats } = setup();
  db.exec(`INSERT INTO browser_visitors VALUES ('a'), ('b'), ('c');
    INSERT INTO browser_days VALUES
    ('2026-12-17', 'x', null, null, null, null, null),
    ('2026-12-18', 'x', 'US', 'Illinois', 'Chicago', 41.9, -87.6),
    ('2026-12-19', 'x', 'JP', null, 'Tokyo', 35.7, 139.7),
    ('2026-12-19', 'y', 'US', 'Illinois', 'Chicago', 41.9, -87.6);`);
  const schema = readFileSync(new URL('schema.sql', import.meta.url), 'utf8');
  db.exec(schema);
  db.exec(schema);
  const { locations } = await (await stats()).json();
  assert.deepEqual(locations.all.map(p => [p.city, p.visitors]), [['Chicago', 2], [null, 1]]);
});

test('old IP counters never enter the new counts and cached scripts only add views', async () => {
  const { db, visit, stats } = setup();
  const today = (await (await stats()).json()).today;
  db.prepare('INSERT INTO daily VALUES (?, 12, 3)').run(today);
  assert.equal((await visit('192.0.2.1', '/', 'bad-id')).status, 400);
  await visit('192.0.2.1', '/', null);
  const data = await (await stats()).json();
  assert.equal(data.visitorStart, null);
  assert.deepEqual(data.totals, { views: 13, visitors: 0 });
  assert.deepEqual(data.locations.week.map(p => [p.city, p.visits, p.visitors]), [['Chicago', 1, 0]]);
  await visit();
  assert.deepEqual((await (await stats()).json()).daily, [{ day: today, views: 14, visitors: 1 }]);
});

test('visits reset after 30 minutes of inactivity, without keeping paths', async t => {
  const { db, visit, stats } = setup();
  let now = Date.parse('2026-12-23T18:00:00Z');
  t.mock.method(Date, 'now', () => now);
  await visit('192.0.2.1', '');
  now += 29 * 60000;
  await visit('192.0.2.1', '/cv/');
  now += 29 * 60000;
  await visit('2001:db8::1', '');
  now += 30 * 60000;
  await visit('2001:db8::2', '');
  const data = await (await stats()).json();
  assert.deepEqual(data.totals, { views: 4, visitors: 1 });
  assert.equal(data.visitCount, 2);
  assert.deepEqual(data.rows.map(row => row.views), [1, 3]);
  assert.equal(data.rows[1].ip, '192.0.2.1');
  assert.equal(data.rows[0].visited_at, now);
  assert(!JSON.stringify(data.rows).includes('path'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM visits').get().n, 0);
});

test('legacy records group by IP and time gap exactly once on redeploy', async () => {
  const { db, stats } = setup();
  const today = (await (await stats()).json()).today;
  const insert = db.prepare('INSERT INTO visits (day, visited_at, ip, path) VALUES (?, ?, ?, ?)');
  insert.run(today, 1, '192.0.2.1', '/');
  insert.run(today, 2, '192.0.2.2', '/');
  insert.run(today, 3, '192.0.2.1', '/cv/');
  insert.run(today, 1800003, '192.0.2.1', '/');
  const schema = readFileSync(new URL('schema.sql', import.meta.url), 'utf8');
  db.exec(schema);
  db.exec(schema);
  const data = await (await stats()).json();
  assert.equal(data.visitCount, 3);
  assert.deepEqual(data.rows.map(row => row.views), [1, 1, 2]);
  assert(!JSON.stringify(data.rows).includes('path'));
});

test('historic city centres supplement unique pins and survive expiry only in aggregate', async t => {
  const { db, visit, stats, env } = setup();
  let now = Date.parse('2026-12-23T18:00:00Z');
  t.mock.method(Date, 'now', () => now);
  await visit();
  await visit('192.0.2.5', '/', second);
  db.exec(`INSERT INTO visit_sessions(id, day, visited_at, last_seen, ip, country, city, views) VALUES
    (3, '2026-12-23', 1, 1, '192.0.2.11', 'US', 'Chicago', 1),
    (4, '2026-12-23', 2, 2, '192.0.2.12', 'CA', 'Example', 2),
    (5, '2026-12-22', 3, 3, '192.0.2.13', 'CA', 'Example', 1),
    (6, '2026-12-23', 4, 4, '192.0.2.14', 'AU', 'Example', 1);
    INSERT INTO session_places VALUES (4, '', 46, -70, 1), (5, '', 46, -70, 1), (6, '', -22, 128, 2);`);
  db.exec(readFileSync(new URL('schema.sql', import.meta.url), 'utf8'));
  const { locations, totals } = await (await stats()).json();
  assert.equal(totals.visitors, 2);
  const counts = points => points.map(p => [p.country, p.visitors, p.visits, p.estimated]).sort();
  assert.deepEqual(counts(locations.week), [['AU', 0, 1, 2], ['CA', 0, 2, 1], ['US', 2, 3, 0]]);
  assert.deepEqual(counts(locations.day), [['AU', 0, 1, 2], ['CA', 0, 1, 1], ['US', 2, 3, 0]]);
  assert.deepEqual(counts(locations.all), counts(locations.week));
  now += 7 * 86400000;
  for (let i = 0; i < 2; i++) await worker.scheduled({ scheduledTime: now }, env);
  const after = await (await stats()).json();
  assert.equal(after.locations.week.length, 0);
  assert.deepEqual(counts(after.locations.all), counts(locations.all));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM session_places').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM visit_sessions').get().n, 0);
});
