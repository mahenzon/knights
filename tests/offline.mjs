import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash, webcrypto } from 'node:crypto';
import { waitForActiveWorker } from '../build/web/offline.mjs';

class Worker extends EventTarget {
  constructor(state) {
    super();
    this.state = state;
  }
  change(state) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}
const installer = new Worker('installing'),
  registration = { installing: installer, active: null, waiting: null };
const installed = waitForActiveWorker(registration);
let finished = false;
installed.then(() => {
  finished = true;
});
installer.change('installed');
await Promise.resolve();
assert.equal(finished, false, 'downloaded is not yet active');
registration.active = installer;
installer.change('activated');
assert.equal(await installed, installer);
const failed = new Worker('installing');
const interrupted = waitForActiveWorker({ installing: failed });
failed.change('redundant');
await assert.rejects(interrupted, /interrupted/);
await assert.rejects(waitForActiveWorker({}), /did not start/);
assert.equal(
  await waitForActiveWorker({ active: installer, installing: failed }),
  installer,
  'a failed update does not disable the existing offline version',
);

const origin = 'https://knights.example',
  scope = `${origin}/games/knights/`,
  prefix = `knights-web:${scope}:`,
  files = [
    'index.html',
    'game.mjs',
    'knights_core.wasm',
    'assets/music.mp3',
    'game-data.json',
    'style.css',
    'art/castle.pack',
  ],
  failedPath = `${scope}knights_core.wasm`,
  stores = new Map([
    [`${prefix}old`, new Map()],
    [`knights-web:${origin}/other/:old`, new Map()],
    ['knights-web-legacy', new Map()],
  ]),
  requests = [],
  listeners = {},
  notices = [],
  progress = [],
  otherNotices = [];
const receive = (value) =>
  value.type === 'offline-progress' ? progress.push(value) : notices.push(value.type);
let unavailable = true,
  wrongRelease = false,
  rollover = false;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const caches = {
  async match(url, { cacheName }) {
    return stores.get(cacheName)?.get(url)?.clone();
  },
  async open(key) {
    if (!stores.has(key)) stores.set(key, new Map());
    const entries = stores.get(key);
    return {
      async match(url) {
        return entries.get(typeof url === 'string' ? url : url.url)?.clone();
      },
      async put(url, response) {
        entries.set(url, new Response(await response.arrayBuffer()));
      },
      async delete(url) {
        return entries.delete(url);
      },
      async keys() {
        return [...entries.keys()].map((url) => new Request(url));
      },
    };
  },
  async keys() {
    return [...stores.keys()];
  },
  async delete(key) {
    return stores.delete(key);
  },
};
const context = vm.createContext({
  VERSION: 'new',
  FILES: files,
  HASHES: Object.fromEntries(files.map((name) => [name, sha256(`download:${scope}${name}`)])),
  crypto: webcrypto,
  AbortSignal,
  URL,
  Response,
  caches,
  fetch: async (url, { signal }) => {
    assert.ok(signal instanceof AbortSignal, 'Offline downloads must be abortable');
    requests.push(url);
    if (unavailable && url === failedPath) return new Response(null, { status: 503 });
    if (wrongRelease || (rollover && requests.length > 6)) return new Response('another release');
    return new Response(`download:${url}`);
  },
  self: {
    location: { origin },
    registration: { scope },
    addEventListener(name, listener) {
      listeners[name] = listener;
    },
    clients: {
      async claim() {},
      async matchAll(options) {
        assert.equal(options.type, 'window');
        assert.equal(options.includeUncontrolled, true, 'first-install windows receive progress');
        return [
          { url: `${scope}?mute=1`, postMessage: receive },
          { url: `${origin}/other/`, postMessage: (value) => otherNotices.push(value) },
        ];
      },
    },
  },
});
vm.runInContext(fs.readFileSync('web/sw.js', 'utf8'), context);
function dispatch(name, fields = {}) {
  let result;
  listeners[name]({
    ...fields,
    waitUntil(promise) {
      result = promise;
    },
  });
  return result;
}
await assert.rejects(dispatch('install'), /Offline download failed/);
assert.ok(stores.has(`${prefix}old`), 'interrupted updates retain the working version');
await dispatch('message', {
  data: { type: 'status' },
  source: { postMessage: receive },
});
assert.deepEqual(notices, ['offline-error'], 'an incomplete download explicitly rejects readiness');
assert.equal(progress.at(-1).completed, files.length - 1);
assert.equal(progress.at(-1).total, files.length);
unavailable = false;
requests.length = 0;
progress.length = 0;
await dispatch('install');
assert.deepEqual(requests, [failedPath], 'retry downloads only the missing file');
assert.deepEqual(
  progress.map((value) => value.completed).sort((a, b) => a - b),
  Array.from({ length: files.length + 1 }, (_, index) => index),
  'progress includes every verified reused file',
);
assert.ok(stores.has(`${prefix}old`), 'installation alone does not evict the active version');

stores.get(`${prefix}new`).set(failedPath, new Response('corrupted cached bytes'));
wrongRelease = true;
requests.length = 0;
await assert.rejects(dispatch('install'), /Offline file version mismatch/);
assert.deepEqual(requests, [failedPath], 'a corrupt cached file must be downloaded again');
assert.equal(stores.get(`${prefix}new`).has(failedPath), false, 'bad cached bytes are discarded');
assert.ok(stores.has(`${prefix}old`), 'a bad response cannot replace the working release');
wrongRelease = false;
requests.length = 0;
await dispatch('install');
assert.deepEqual(requests, [failedPath], 'retry retains the already verified files');

stores.delete(`${prefix}new`);
rollover = true;
requests.length = 0;
await assert.rejects(dispatch('install'), /Offline file version mismatch/);
assert.equal(stores.get(`${prefix}new`).size, 6, 'an HTTP 200 from the next release is not cached');
assert.ok(stores.has(`${prefix}old`), 'deployment during download preserves the active release');
await dispatch('message', {
  data: { type: 'status' },
  source: { postMessage: receive },
});
assert.deepEqual(
  notices,
  ['offline-error', 'offline-error'],
  'a mixed release cannot report ready',
);
rollover = false;
requests.length = 0;
await dispatch('install');
assert.deepEqual(requests, [`${scope}art/castle.pack`]);
await dispatch('message', { data: { type: 'status' }, source: { postMessage: receive } });
assert.equal(notices.at(-1), 'offline-ready', 'a complete cache acknowledges status');
assert.equal(progress.at(-1).completed, files.length);
await dispatch('activate');
assert.deepEqual(notices, ['offline-error', 'offline-error', 'offline-ready', 'offline-ready']);
assert.deepEqual(otherNotices, [], 'messages never reach another installation scope');
assert.equal(stores.has(`${prefix}old`), false);
assert.equal(stores.get(`${prefix}new`).size, files.length);
assert.ok(
  stores.has(`knights-web:${origin}/other/:old`),
  'other installation caches are preserved',
);
assert.ok(stores.has('knights-web-legacy'), 'unscoped legacy caches have unknown ownership');

stores.get(`${prefix}new`).delete(failedPath);
await dispatch('message', { data: { type: 'status' }, source: { postMessage: receive } });
assert.equal(notices.at(-1), 'offline-error', 'an evicted active file requires repair');
requests.length = 0;
unavailable = true;
await dispatch('message', { data: { type: 'repair-offline' }, source: { postMessage: receive } });
assert.equal(notices.at(-1), 'offline-error', 'failed repair is retryable');
assert.deepEqual(requests, [failedPath]);
assert.equal(stores.get(`${prefix}new`).size, files.length - 1, 'repair preserves usable files');
unavailable = false;
requests.length = 0;
await Promise.all([
  dispatch('message', { data: { type: 'repair-offline' }, source: { postMessage: receive } }),
  dispatch('message', { data: { type: 'repair-offline' }, source: { postMessage: receive } }),
]);
assert.deepEqual(requests, [failedPath], 'simultaneous repair requests share one verified refill');
assert.equal(stores.get(`${prefix}new`).size, files.length);
assert.deepEqual(notices.slice(-2), ['offline-ready', 'offline-ready']);
await dispatch('message', { data: { type: 'status' }, source: { postMessage: receive } });
assert.equal(notices.at(-1), 'offline-ready', 'the unchanged active worker is ready after repair');

let offlinePage;
listeners.fetch({
  request: { method: 'GET', url: `${scope}?mute=1`, mode: 'navigate', headers: new Headers() },
  respondWith(result) {
    offlinePage = result;
  },
});
assert.equal(await (await offlinePage).text(), `download:${scope}index.html`);

const changedPath = `${scope}game.mjs`,
  missingPath = `${scope}assets/music.mp3`,
  priorKey = `${prefix}previous`,
  nestedKey = `${prefix}nested/:old`,
  prior = new Map(
    files
      .map((name) => `${scope}${name}`)
      .filter((url) => url !== missingPath)
      .map((url) => [
        url,
        new Response(url === changedPath ? 'previous release' : `download:${url}`),
      ]),
  );
stores.delete(`${prefix}new`);
stores.set(nestedKey, new Map([[missingPath, new Response(`download:${missingPath}`)]]));
stores.set(priorKey, prior);
requests.length = 0;
await dispatch('install');
assert.deepEqual(
  requests.sort(),
  [changedPath, missingPath].sort(),
  'updates download only files without a matching hash in the same scope',
);
assert.equal(stores.get(`${prefix}new`).size, files.length, 'reused files populate the new cache');
assert.equal(await prior.get(changedPath).clone().text(), 'previous release');
await dispatch('activate');
assert.ok(stores.has(nestedKey), 'activation preserves a nested scope that starts with a colon');

const manifest = JSON.parse(fs.readFileSync('build/web/manifest.webmanifest'));
assert.equal(manifest.display, 'fullscreen', 'Installed game requests hidden system bars');
const builtWorker = fs.readFileSync('build/web/sw.js', 'utf8'),
  packed = JSON.parse(builtWorker.match(/const FILES=(.*);/)[1]),
  hashes = JSON.parse(builtWorker.match(/const HASHES=(.*);/)[1]);
assert.deepEqual(Object.keys(hashes), packed, 'every offline file has an expected digest');
for (const name of packed)
  assert.equal(hashes[name], sha256(fs.readFileSync(`build/web/${name}`)), name);
const { sounds } = JSON.parse(fs.readFileSync('build/web/game-data.json'));
const { cases } = JSON.parse(fs.readFileSync('tests/fixtures/music-transitions.json'));
const playableAudio = new Set([
  ...[...sounds.creeps, ...Object.values(sounds.other)].flat().filter(Boolean),
  ...cases
    .filter((entry) => entry.request === 0 || entry.request === 1)
    .map((entry) => entry.state.file),
]);
assert.deepEqual(
  packed.filter((path) => /\.(wav|mp3)$/.test(path)).sort(),
  [...playableAudio].map((name) => `assets/${name}`).sort(),
  'offline installs download exactly the registered effects and selected tracks',
);
for (const name of fs.readdirSync('dist/assets').filter((name) => /\.(wav|mp3)$/.test(name)))
  assert.deepEqual(
    fs.readFileSync(`build/web/assets/${name}`),
    fs.readFileSync(`dist/assets/${name}`),
  );
for (const icon of [
  ...manifest.icons,
  { src: './apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
]) {
  const png = fs.readFileSync(`build/web/${icon.src}`);
  assert.equal(icon.type, 'image/png');
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.sizes);
  assert.deepEqual(png, fs.readFileSync(`web/${icon.src}`), 'packaged icon matches the source');
  assert.ok(packed.includes(icon.src.slice(2)), 'icon is in the offline allowlist');
}
assert.deepEqual(
  manifest.icons.map((icon) => icon.sizes),
  ['192x192', '512x512'],
);
const html = fs.readFileSync('build/web/index.html', 'utf8');
assert.ok(html.includes('href="./apple-touch-icon.png"'));
const preview = new URL(html.match(/<meta property="og:image" content="([^"]+)"/)[1]);
assert.equal(preview.origin, 'https://knights.mahenzon.ru');
const previewPath = preview.pathname.slice(1);
assert.ok(fs.existsSync(`build/web/${previewPath}`), 'the social preview is published');
assert.ok(!packed.includes(previewPath), 'the social preview stays out of the offline download');
console.log(
  'Offline: interrupted and mixed releases reject, updates and retries reuse verified files, subpath launch works.',
);
