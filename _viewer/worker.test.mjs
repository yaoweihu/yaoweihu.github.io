import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from './worker.mjs';
import { viewerToken } from '../assets/js/viewer-password.js';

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
  function request(path, headers = {}, body) {
    const req = new Request('https://example.org' + path, {
      method: body ? 'POST' : 'GET', headers: { origin, 'CF-Connecting-IP': '192.0.2.1', ...headers }, body,
    });
    req.cf = { country: 'US', city: 'Chicago' };
    return worker.fetch(req, env);
  }
  const visit = (ip = '192.0.2.1', path = '/') => request('/visit',
    { 'CF-Connecting-IP': ip, 'Content-Length': Buffer.byteLength(path) }, path);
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
  await visit('2001:db8::1');
  const data = await (await stats()).json();
  assert.deepEqual(data.totals, { views: 4, visitors: 2 });
  assert.deepEqual(data.daily, [
    { day: '2026-03-07', views: 1, visitors: 1 },
    { day: '2026-03-08', views: 3, visitors: 2 },
  ]);
  assert.equal(data.rows[0].city, 'Chicago');
  assert.equal(data.rows[1].path, '/cv/');
  current = Date.parse('2026-03-14T05:00:00Z');
  assert.equal((await stats('?day=2026-03-07')).status, 400);
  await worker.scheduled({ scheduledTime: current }, env);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM visits').get().n, 3);
  assert.equal((await (await stats('?day=2026-03-08')).json()).rows.length, 3);
  current += 86400000;
  await worker.scheduled({ scheduledTime: current }, env);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM visits').get().n, 0);
  await visit();
  assert.deepEqual((await (await stats()).json()).totals, { views: 5, visitors: 2 });
});

test('paging does not duplicate rows when another view arrives', async () => {
  const { visit, stats } = setup();
  for (let i = 0; i < 51; i++) await visit();
  const first = await (await stats()).json();
  assert.equal(first.rows.length, 50);
  await visit();
  const last = await (await stats('?before=' + first.next)).json();
  assert.deepEqual(last.rows.map(r => r.id), [1]);
  assert.equal(last.next, null);
});
