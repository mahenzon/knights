// Optional regression with a disposable profile. Only the test page and allowlisted game files are served.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defend } from '../helpers/defend.mjs';

const suite = process.argv[2] ?? 'update';
if (!['update', 'campaign', 'recovery', 'handoff'].includes(suite))
  throw Error('Expected update, campaign, recovery or handoff');
const chrome =
  process.env.CHROME_BIN ||
  (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : 'google-chrome');
const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const current = fileURLToPath(new URL('../../build/web/', import.meta.url));
const previous = process.argv[3] ?? current;
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.mjs': 'text/javascript',
  '.js': 'text/javascript',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

function makeRelease(tag) {
  const root = tag === 'previous' ? previous : current;
  const build = (file) => readFileSync(join(root, file));
  const worker = build('sw.js').toString();
  const files = JSON.parse(worker.match(/const FILES=(.*);/)[1]);
  const hashes = JSON.parse(worker.match(/const HASHES=(.*);/)[1]);
  const modified = new Map();
  // Give even identical builds one changed file which the worker must fetch and verify.
  let index = build('index.html')
    .toString()
    .replace('<html lang="en">', `<html lang="en" data-release="${tag}">`);
  // Exercise the installed startup gate without installing anything on the host.
  if (suite === 'update')
    index = index.replace(
      '</head>',
      `<script>Object.defineProperty(navigator, 'standalone', {value: true})</script></head>`,
    );
  if (suite === 'handoff')
    index = index.replace(
      '</head>',
      `<script>if (frameElement?.hasAttribute('data-installed')) Object.defineProperty(navigator, 'standalone', {value: true})</script></head>`,
    );
  modified.set('index.html', index);
  if (suite === 'campaign')
    modified.set('game.mjs', [build('game.mjs'), defend, read('driver.mjs')].join('\n'));
  for (const [path, bytes] of modified)
    hashes[path] = createHash('sha256').update(bytes).digest('hex');
  modified.set(
    'sw.js',
    worker
      .replace(/const VERSION=.*;/, `const VERSION="${tag}";`)
      .replace(/const HASHES=.*;/, `const HASHES=${JSON.stringify(hashes)};`),
  );
  return (file) => modified.get(file) ?? (files.includes(file) ? build(file) : undefined);
}

let release = suite === 'update' ? 'previous' : 'initial';
let content = makeRelease(release);
const finished = Promise.withResolvers();
const stalledRequest = Promise.withResolvers();
const server = createServer((req, res) => {
  const { pathname: path, searchParams } = new URL(req.url, 'http://127.0.0.1');
  res.setHeader('Cache-Control', 'no-store');
  const reply = (status, body = '') => {
    res.writeHead(status);
    res.end(body);
  };
  if (path === '/') {
    res.setHeader('Content-Type', 'text/html');
    return reply(
      200,
      `<iframe width="960" height="640"></iframe><script type="module" src="/${suite}.mjs"></script>`,
    );
  }
  if (path === '/harness.mjs' || path === `/${suite}.mjs`) {
    res.setHeader('Content-Type', 'text/javascript');
    return reply(200, read(path.slice(1)));
  }
  if (path === '/report' && req.method === 'POST') {
    let report = '';
    req.on('data', (chunk) => {
      report += chunk;
    });
    req.on('end', () => {
      const { error, done, log } = JSON.parse(report);
      if (log) console.log(log);
      reply(204);
      if (error) finished.reject(Error(error));
      if (done) finished.resolve();
    });
    return;
  }
  if (path === '/stalled' && suite === 'recovery')
    return stalledRequest.promise.then(() => reply(204));
  if (path === '/release' && req.method === 'POST') {
    const next = searchParams.get('v');
    if (
      !['initial', 'interrupted', 'ready', 'offline', 'next', 'entry', 'dependency'].includes(next)
    )
      return reply(400);
    release = next;
    // The failed download and the retry serve byte-identical workers.
    if (release !== 'offline') content = makeRelease(release === 'interrupted' ? 'ready' : release);
    if (suite === 'recovery' && release === 'ready') stalledRequest.promise.then((fail) => fail());
    return reply(204);
  }
  if (!path.startsWith('/game/')) return reply(404);
  const file = path.slice(6) || 'index.html';
  if (
    (release === 'entry' && file === 'game.mjs') ||
    (release === 'dependency' && file === 'offline.mjs')
  )
    return reply(503);
  if (suite === 'recovery' && release === 'interrupted' && file === 'index.html')
    return stalledRequest.resolve(() => reply(503));
  if (release === 'offline' || (release === 'interrupted' && file === 'index.html'))
    return reply(503);
  res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream');
  const body = content(file);
  reply(body === undefined ? 404 : 200, body);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const profile = mkdtempSync(join(tmpdir(), 'knights-browser-'));
const browser = spawn(
  chrome,
  [
    '--headless',
    '--disable-background-networking',
    '--no-default-browser-check',
    '--no-first-run',
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required',
    `--user-data-dir=${profile}`,
    `http://127.0.0.1:${server.address().port}/`,
  ],
  { stdio: 'ignore' },
);
const timeout = setTimeout(
  () => finished.reject(Error('Browser test timed out')),
  suite === 'campaign' ? 600000 : 90000,
);
try {
  await Promise.race([
    finished.promise,
    once(browser, 'exit').then(([code]) => {
      throw Error(`Chrome exited: ${code}`);
    }),
  ]);
} finally {
  clearTimeout(timeout);
  server.close();
  server.closeAllConnections();
  if (browser.pid && browser.exitCode === null && browser.signalCode === null) {
    const exit = once(browser, 'exit');
    browser.kill();
    await exit;
  }
  rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
}
