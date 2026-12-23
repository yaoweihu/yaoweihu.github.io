import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { viewerToken } from '../assets/js/viewer-password.js';

if (!process.stdin.isTTY) throw new Error('Run this command in a private terminal.');
process.chdir(import.meta.dirname);
const prompt = createInterface({
  input: process.stdin,
  output: new Writable({ write(chunk, encoding, done) { done(); } }),
  terminal: true,
  historySize: 0,
});
let token;
try {
  process.stdout.write('New viewer password (hidden): ');
  const password = await prompt.question('');
  process.stdout.write('\nRepeat password (hidden): ');
  const repeat = await prompt.question('');
  process.stdout.write('\n');
  if (!password || password !== repeat) throw new Error('Passwords must match and be nonempty.');
  token = await viewerToken(password);
} finally {
  prompt.close();
}

execFileSync('npx', ['--yes', 'wrangler@4.177.0', 'secret', 'put', 'VIEWER_TOKEN',
  '--name', 'yaoweihu-viewer'], {
  input: token, stdio: ['pipe', 'inherit', 'inherit'],
});
