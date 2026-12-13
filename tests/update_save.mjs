import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { mock } from 'node:test';
import * as offline from '../build/web/offline.mjs';

const source = fs.readFileSync('web/game.mjs', 'utf8');
const section = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));
for (const phase of ['battle', 'failed', 'menu']) {
  const stored = new Map([['save-campaign', 'previous checkpoint']]),
    requests = [],
    controls = { '#offline': {}, '#update': {}, '#app-update': {} },
    worker = Object.assign(new EventTarget(), {
      state: 'activated',
      postMessage: ({ type }) => {
        requests.push(type);
        if (type === 'status')
          queueMicrotask(() => {
            serviceWorker.dispatchEvent(
              Object.assign(new Event('message'), {
                data: { type: 'offline-ready' },
                source: worker,
              }),
            );
          });
      },
    }),
    registration = { active: worker, waiting: worker },
    serviceWorker = Object.assign(new EventTarget(), {
      controller: worker,
      register: async () => registration,
    });
  let writable = false,
    writes = 0,
    reloads = 0,
    stops = 0;
  const context = vm.createContext({
    core: {
      memory: { buffer: new Uint8Array([1, 2, 3, 4]).buffer },
      save_ptr: () => 0,
      save_len: () => 4,
    },
    run: phase === 'menu' ? null : { mode: 'campaign', phase },
    screen: phase === 'menu' ? 'menu' : 'game',
    optionReturnToGame: false,
    activePointer: null,
    pausePressed: false,
    state: () => [],
    SAVE_KEY: 'save',
    btoa: (value) => Buffer.from(value, 'binary').toString('base64'),
    storageSet(key, value) {
      writes++;
      if (!writable) return false;
      stored.set(key, value);
      return true;
    },
    clock: { stop() {} },
    pauseScreen() {},
    stopAudio: () => stops++,
    location: { reload: () => reloads++ },
    notice: {},
    message(text) {
      context.notice.textContent = text;
    },
    setTimeout(callback) {
      context.dismiss = callback;
    },
    checkUpdates: null,
    offlineTask: null,
    preparingOffline: false,
    isSecureContext: true,
    navigator: { serviceWorker },
    ...offline,
    $: (selector) => controls[selector],
  });
  vm.runInContext(
    section('function clearRunSave()', 'function finishRun()') +
      section('function save()', 'async function resumeSaved(') +
      section('function pause(', 'function pauseScreen(') +
      section('async function offline()', 'navigator.serviceWorker?.addEventListener'),
    context,
  );
  await context.offline();
  assert.equal(controls['#update'].hidden, false);
  assert.equal(
    controls['#app-update'].hidden,
    false,
    'An installed app can apply a waiting update',
  );
  requests.length = 0;
  const screen = context.screen;
  context.screen = 'restoring';
  await controls['#update'].onclick();
  assert.deepEqual(requests, [], 'Updates must wait for a restore or its retry panel');
  assert.equal(reloads, 0);
  context.dismiss();
  context.screen = screen;
  if (phase === 'failed' || phase === 'menu') {
    context.screen = phase === 'failed' ? 'result' : 'continue';
    await controls['#update'].onclick();
    assert.deepEqual(requests, [], 'Updates must not discard an unanswered prompt or score');
    assert.match(context.notice.textContent, /Finish this prompt/);
    context.dismiss();
    assert.equal(context.notice.textContent, '');
    context.screen = screen;
  }
  if (phase === 'menu') {
    const send = worker.postMessage;
    worker.postMessage = () => {
      throw Error('Worker stopped');
    };
    await controls['#app-update'].onclick();
    assert.equal(controls['#app-update'].textContent, 'Retry update');
    serviceWorker.dispatchEvent(new Event('controllerchange'));
    assert.equal(reloads, 0, 'Failed activation must detach the reload listener');
    worker.postMessage = send;
  }
  let applying = controls['#app-update'].onclick();
  if (phase !== 'menu') {
    await applying;
    assert.equal(writes, 1, 'An update pauses and checkpoints the battle only once');
    assert.equal(context.screen, 'paused');
    assert.deepEqual(requests, [], 'Storage failure must not activate a new worker');
    assert.equal(reloads, 0, 'Storage failure must not discard the current game');
    assert.equal(stops, 0);
    assert.equal(stored.get('save-campaign'), 'previous checkpoint');
    writable = true;
    applying = controls['#update'].onclick();
    const saved = JSON.parse(stored.get('save-campaign'));
    if (phase === 'failed') assert.equal(saved, null, 'Retire defeat before updating');
    else assert.equal(saved.state, 'AQIDBA==', 'Save the live engine before updating');
  }
  await controls['#update'].onclick();
  assert.deepEqual(requests, ['activate-update'], 'A double tap must only activate once');
  serviceWorker.dispatchEvent(new Event('controllerchange'));
  await applying;
  assert.equal(stops, 1);
  assert.equal(reloads, 1);
  serviceWorker.dispatchEvent(new Event('controllerchange'));
  assert.equal(reloads, 1, 'One successful update causes one reload');
}
mock.timers.enable({ apis: ['setTimeout'] });
try {
  const container = new EventTarget();
  const worker = Object.assign(new EventTarget(), { state: 'installed', postMessage() {} });
  const stalled = assert.rejects(offline.activateUpdate(container, worker), /timed out/);
  mock.timers.tick(15_000);
  await stalled;
  let reloaded = false;
  const retry = offline.activateUpdate(container, worker).then(() => {
    reloaded = true;
  });
  container.controller = worker;
  worker.state = 'activating';
  container.dispatchEvent(new Event('controllerchange'));
  await Promise.resolve();
  assert.equal(reloaded, false, 'Safari can change controllers before activation finishes');
  worker.state = 'activated';
  worker.dispatchEvent(new Event('statechange'));
  await retry;
  assert.equal(reloaded, true);
} finally {
  mock.timers.reset();
}
// A navigation can start the browser's own update before register() resolves.
const installer = Object.assign(new EventTarget(), { state: 'installing' });
let checks = 0;
const registration = {
  active: { state: 'activated' },
  installing: installer,
  waiting: null,
  async update() {
    checks++;
    if (checks === 1) throw Error('Interrupted connection');
  },
};
let offered;
const check = offline.watchUpdates(registration, (waiting) => {
  offered = waiting;
});
await check();
assert.equal(checks, 0, 'Reuse a download that started before the app registered its listener');
registration.installing = null;
registration.waiting = installer;
installer.state = 'installed';
installer.dispatchEvent(new Event('statechange'));
assert.equal(offered, true, 'An already installing worker still becomes available');
await check(true);
assert.equal(checks, 0, 'No competing download while an update is ready');
registration.waiting = null;
installer.state = 'redundant';
installer.dispatchEvent(new Event('statechange'));
assert.equal(offered, false);
await check();
await check(true);
await check();
assert.equal(checks, 2, 'Reconnect retries a failed update and foreground checks are throttled');
const next = Object.assign(new EventTarget(), { state: 'installing' });
registration.installing = next;
registration.onupdatefound();
await check(true);
registration.installing = null;
registration.waiting = next;
next.state = 'installed';
next.dispatchEvent(new Event('statechange'));
assert.equal(offered, true, 'A later update is offered without a reload');
registration.waiting = null;
next.state = 'activated';
next.dispatchEvent(new Event('statechange'));
assert.equal(checks, 2, 'A successful installation clears any pending reconnect');

const interrupted = Object.assign(new EventTarget(), { state: 'installing' });
registration.installing = interrupted;
registration.onupdatefound();
await check(true);
await check(true);
assert.equal(checks, 2, 'Do not start overlapping downloads');
registration.installing = null;
interrupted.state = 'redundant';
interrupted.dispatchEvent(new Event('statechange'));
await Promise.resolve();
assert.equal(checks, 3, 'A reconnect during a failed installation triggers exactly one retry');

const pending = Promise.withResolvers();
registration.update = async () => {
  checks++;
  await pending.promise;
};
const running = check(true);
await check(true);
await check(true);
assert.equal(checks, 4);
pending.reject(Error('Lost connection while checking'));
await running;
await new Promise(setImmediate);
assert.equal(checks, 5, 'A pending check retries once, even when the retry also fails');
console.log('Update: failed battle/defeat saves block activation; retry and menu update succeed.');
