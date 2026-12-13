import {
  assert,
  button,
  click,
  closeGame,
  element,
  fail,
  log,
  menuReady,
  openGame,
  page,
  release,
  report,
  wait,
} from './harness.mjs';

async function startup() {
  // Neither failure reaches the game's boot() handler.
  await release('entry');
  document.querySelector('iframe').src = '/game/?mute=1';
  for (const [broken, next] of [
    ['entry', 'dependency'],
    ['dependency', 'initial'],
  ]) {
    await wait(
      () => element('html')?.dataset.release === broken && button('Try again'),
      `retry after missing ${broken}`,
    );
    assert(element('#loading').hidden, 'Failed load must stop showing progress');
    await release(next);
    await click('Try again');
  }
  await wait(() => element('html')?.dataset.release === 'initial', 'working release');
  await menuReady();
  assert(
    !element('link[rel="modulepreload"][href="./game.mjs"]'),
    'Safari can retain failed preloads on retry',
  );
  await click('Credits');
  assert(!button('Visit'), 'The retired site must not be linked');
  await click('Done');
  await log('Recovered from missing entry module and dependency');
}

async function resetOptions(key, checkpoint) {
  const scores = JSON.stringify([[{ name: 'PLAYER', score: 100, highlighted: true }], []]);
  localStorage.setItem('knights-scores', scores);
  localStorage.setItem('knights-completed', JSON.stringify({ 'normal:0': true }));
  await click('Options');
  await click('Hard');
  await click('Reverse Orientation (Siege mode)');
  await click('Reset');
  await click('YES');
  const settings = JSON.parse(localStorage.getItem('knights-onrush-settings-v1'));
  assert(
    settings.difficulty === 'normal' && settings.reverse === false,
    'Reset left custom settings',
  );
  assert(localStorage.getItem('knights-completed') === '{}', 'Reset left the map unlocked');
  assert(localStorage.getItem('knights-scores') === scores, 'Reset changed scores');
  assert(localStorage.getItem(key) === checkpoint, 'Reset changed the saved battle');
  await click('Done');
  await log('Reset kept scores and saved progress while clearing map unlocks and preferences');
}

async function earlyReconnect() {
  const registration = await page().navigator.serviceWorker.getRegistration();
  const active = registration.active;
  await release('interrupted');
  page().dispatchEvent(new Event('online'));
  // Keep the 503 pending until the browser has actually received the online event.
  await fetch('/stalled', { signal: AbortSignal.timeout(20000) });
  const failed = registration.installing;
  assert(failed?.state === 'installing', 'Expected an in-flight download');
  page().dispatchEvent(new Event('online'));
  await release('ready');
  await wait(() => failed.state === 'redundant', 'failed installer');
  await wait(() => registration.waiting && button('Update game'), 'queued reconnect retry');
  assert(registration.active === active, 'The previous version must stay active');
  await log('An early reconnect retried after installation failed');
}

async function recovery() {
  await startup();
  const key = 'knights-onrush-save-v2-endless';
  const choose = async () => {
    await click('Play');
    await click('Endless Siege');
  };
  await choose();
  await wait(() => localStorage.getItem(key), 'endless checkpoint');
  if (button('Resume')) await click('Resume');
  await click('Pause game');
  await wait(() => button('Resume'), 'paused battle');
  await closeGame();
  const checkpoint = localStorage.getItem(key);
  await openGame();
  await resetOptions(key, checkpoint);
  await choose();
  await wait(() => button('YES'), 'first Continue offer');
  await closeGame();
  assert(localStorage.getItem(key) === checkpoint, 'Closing a prompt changed the save');
  await openGame();
  await choose();
  await wait(() => button('YES'), 'Continue after restart');
  await click('YES');
  await wait(() => button('Resume'), 'paused recovery');
  await closeGame();

  // Old clients marked the slot unavailable before a player could answer.
  const legacy = JSON.stringify({ ...JSON.parse(checkpoint), available: false });
  localStorage.setItem(key, legacy);
  await openGame();
  await earlyReconnect();
  await choose();
  const storage = page().Storage.prototype;
  const write = storage.setItem;
  try {
    storage.setItem = function (name, value) {
      if (name === key) throw new DOMException('Full', 'QuotaExceededError');
      write.call(this, name, value);
    };
    await click('YES');
    await wait(() => button('Retry'), 'failed migration');
    await click('Update game');
    assert(element('#notice').textContent.includes('Finish this prompt'), 'Update was not blocked');
    assert(localStorage.getItem(key) === legacy, 'Failed restore changed the checkpoint');
    await click('Back');
  } finally {
    storage.setItem = write;
  }
  await click('Endless Siege');
  await click('YES');
  await wait(() => button('Resume'), 'recovered after Back');
  assert(
    JSON.parse(localStorage.getItem(key)).state === JSON.parse(checkpoint).state,
    'Wrong battle',
  );
  await click('Update game');
  await wait(() => element('html')?.dataset.release === 'ready', 'safe update');
  await menuReady();
  await choose();
  await click('NO');
  assert(localStorage.getItem(key) === 'null', 'Explicit decline did not retire the run');
  await log('Prompt restart, legacy migration failure, guarded update, Back and NO passed');
}
recovery().then(() => report({ done: true }), fail);
