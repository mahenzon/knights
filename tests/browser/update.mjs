import {
  assert,
  button,
  click,
  closeGame,
  element,
  fail,
  key,
  log,
  menuReady,
  openGame,
  page,
  release,
  report,
  wait,
} from './harness.mjs';
async function testUpdate() {
  await openGame('previous', true);
  assert(page().navigator.standalone, 'Expected installed startup');
  await log('First release cached');
  await click('Play');
  await click('Campaign');
  await click('Play');
  await wait(() => localStorage.getItem(key), 'campaign checkpoint');
  if (button('Resume')) await click('Resume');
  await wait(() => !element('#pause').hidden, 'battle');
  await click('Pause game');
  await wait(() => button('Resume'), 'pause');
  const checkpoint = localStorage.getItem(key);
  // Older installed clients rely on the browser's own navigation update check.
  await closeGame();
  await release('initial');
  await openGame('previous', true);
  const outer = await navigator.serviceWorker.getRegistration('/game/');
  await wait(() => outer.waiting, 'automatic download on relaunch');
  const installing = outer.waiting;
  await closeGame();
  await wait(() => installing.state === 'activated', 'activation after last game closes');
  await release('offline');
  await openGame('initial', true);
  assert(localStorage.getItem(key) === checkpoint, 'Automatic update changed the paused save');
  await click('Play');
  await click('Campaign');
  await click('YES');
  await click('Resume');
  await wait(
    () => !element('#pause').hidden && !element('#music').paused,
    'offline battle with audio',
  );
  await click('Pause game');
  await wait(() => button('Resume'), 'pause after automatic update');
  await log('Automatic download, activation on close and offline resume with audio passed');
  const afterResume = localStorage.getItem(key);
  const registration = await page().navigator.serviceWorker.getRegistration();
  const active = registration.active;
  await release('interrupted');
  let failed;
  registration.addEventListener(
    'updatefound',
    () => {
      failed = registration.installing;
    },
    { once: true },
  );
  page().dispatchEvent(new Event('online'));
  await wait(() => failed?.state === 'redundant', 'interrupted update rejected');
  assert(
    registration.active === active && !registration.waiting,
    'Previous release must stay active',
  );
  assert(element('#update').hidden, 'A partial update must never be offered');
  await log('Interrupted update retained the active release');
  await release('ready');
  page().dispatchEvent(new Event('online'));
  await wait(() => registration.waiting && !element('#update').hidden, 'retry on reconnect');
  assert(registration.active === active && button('Resume'), 'Update must not interrupt gameplay');
  element('html').classList.add('immersive');
  assert(!button('Update game'), 'Expanded app keeps update controls out of the battle');
  element('html').classList.remove('immersive');
  await release('offline');
  await click('Update game');
  await wait(() => element('html')?.dataset.release === 'ready', 'activation and offline reload');
  await menuReady();
  assert(localStorage.getItem(key) === afterResume, 'Reload must preserve exact paused save');
  await click('Play');
  await click('Campaign');
  await click('YES');
  await click('Resume');
  await wait(() => !element('#pause').hidden, 'offline battle');
  await log('Updated offline, resumed saved campaign');
  await click('Pause game');
  await click('Abort');
  await click('Menu');
  element('html').classList.add('immersive');
  await release('next');
  page().dispatchEvent(new Event('online'));
  await click('Update game');
  await wait(() => element('html')?.dataset.release === 'next', 'expanded menu update');
  await menuReady();
  await log('Expanded menu applied a second release');
}
testUpdate().then(() => report({ done: true }), fail);
