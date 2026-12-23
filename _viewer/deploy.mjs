// Run from a private terminal. This configures Cloudflare, not GitHub Pages.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { viewerToken } from '../assets/js/viewer-password.js';

process.chdir(import.meta.dirname);
process.env.WRANGLER_HIDE_BANNER = 'true';
function wrangler(args, options = {}) {
  return execFileSync('npx', ['--yes', 'wrangler@4.177.0', ...args], {
    stdio: 'inherit', encoding: 'utf8', ...options,
  });
}
function json(...args) {
  return JSON.parse(wrangler(args, { stdio: ['inherit', 'pipe', 'inherit'] }));
}

const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'));
const binding = config.d1_databases[0];
const findDB = () => json('d1', 'list', '--json').find(db => db.name === binding.database_name);
if (!process.env.CLOUDFLARE_API_TOKEN) {
  try {
    json('whoami', '--json');
  } catch {
    wrangler(['login', '--scopes', 'account:read', 'user:read', 'workers_scripts:write', 'd1:write']);
  }
}
let db = findDB();
if (!db) {
  wrangler(['d1', 'create', binding.database_name, '--no-update-config']);
  db = findDB();
}
if (!db?.uuid) throw new Error('D1 database not found. Check your Cloudflare account.');
binding.database_id = db.uuid;
const file = 'wrangler.deploy.json';
writeFileSync(file, JSON.stringify(config, null, 2));
wrangler(['d1', 'execute', 'DB', '--config', file, '--remote', '--file=schema.sql', '--yes']);

mkdirSync('.wrangler', { recursive: true });
const output = resolve('.wrangler/deploy.jsonl');
writeFileSync(output, '');
wrangler(['deploy', '--config', file], {
  env: { ...process.env, WRANGLER_OUTPUT_FILE_PATH: output },
});
const deployment = readFileSync(output, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  .find(entry => entry.type === 'deploy');
const api = deployment?.targets.find(target => /^https:\/\/yaoweihu-viewer\.[a-z0-9-]+\.workers\.dev$/.test(target));
if (!api) throw new Error('Check the workers.dev subdomain and retry deployment.');

// Keep the deduplication secret stable, even when rotating the viewer key.
const existing = json('secret', 'list', '--config', file).map(secret => secret.name);
const secrets = {};
const keyDir = resolve(homedir(), '.config', 'yaoweihu-viewer');
const keyFile = resolve(keyDir, 'viewer-password.txt');
const pendingKey = keyFile + '.pending';
if (!existing.includes('IP_SECRET')) secrets.IP_SECRET = randomBytes(32).toString('hex');
if (!existing.includes('VIEWER_TOKEN') || process.argv.includes('--rotate-key')) {
  const password = randomBytes(24).toString('base64url');
  secrets.VIEWER_TOKEN = await viewerToken(password);
  mkdirSync(keyDir, { recursive: true, mode: 0o700 });
  writeFileSync(pendingKey, password + '\n', { mode: 0o600, flag: 'wx' });
}
if (Object.keys(secrets).length) {
  wrangler(['secret', 'bulk', '--config', file], {
    stdio: ['pipe', 'inherit', 'inherit'], input: JSON.stringify(secrets),
  });
  if (secrets.VIEWER_TOKEN) {
    renameSync(pendingKey, keyFile);
    console.log('Initial viewer password saved to ' + keyFile);
  }
}
const site = readFileSync('../_config.yml', 'utf8');
if (!/^viewer_api: "[^"]*"/m.test(site)) throw new Error('Missing viewer_api setting');
writeFileSync('../_config.yml', site.replace(/^viewer_api: "[^"]*"/m, 'viewer_api: "' + api + '"'));
console.log('Worker configured. Publish the site changes to activate /viewer/.');
