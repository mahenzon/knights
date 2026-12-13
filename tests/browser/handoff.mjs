import {
  assert,
  button,
  click,
  closeGame,
  element,
  fail,
  key,
  log,
  openGame,
  page,
  report,
  wait,
} from './harness.mjs';

// Two same-origin windows use the real Web Locks, messaging and browser storage.
const browser = document.createElement('iframe');
browser.width = '960';
browser.height = '640';
document.body.append(browser);
const site = (selector) => browser.contentDocument.querySelector(selector);
const siteButton = (label) =>
  [...browser.contentDocument.querySelectorAll('button')].find(
    (b) =>
      (b.textContent === label || b.getAttribute('aria-label') === label) &&
      b.getClientRects().length,
  );
async function openSite() {
  browser.src = '/game/?mute=1';
  await wait(
    () => siteButton('Play') && site('#offline').textContent === 'Ready offline',
    'website menu',
  );
}
async function tapSite(label) {
  await wait(() => siteButton(label), label);
  browser.contentWindow.focus();
  siteButton(label).click();
}
async function closeSite() {
  browser.src = 'about:blank';
  await wait(() => browser.contentWindow.location.href === 'about:blank', 'close website');
}
async function handoff() {
  document.querySelector('iframe').dataset.installed = '';
  await openSite();
  const win = browser.contentWindow;
  const install = new win.Event('beforeinstallprompt', { cancelable: true });
  let prompted = false;
  install.prompt = async () => {
    prompted = true;
  };
  install.userChoice = Promise.resolve({ outcome: 'accepted' });
  win.dispatchEvent(install);
  await tapSite('Install app');
  assert(prompted, 'The install action must use the native prompt');
  win.dispatchEvent(new win.Event('appinstalled'));
  await openGame();
  assert(page().navigator.standalone, 'Expected installed window');
  assert(!siteButton('Play'), 'The original website must stop taking input');
  await click('Play');
  await click('Campaign');
  await click('Play');
  await wait(
    () => localStorage.getItem(key) && (button('Pause game') || button('Resume')),
    'first battle',
  );
  const saved = localStorage.getItem(key);
  await closeSite();
  assert(
    localStorage.getItem(key) === saved,
    'Closing the original website overwrote the new game',
  );
  await closeGame();
  await log('Install app → open the app → play without closing the browser passed');

  // A later app launch can find a real battle in an ordinary website tab.
  await openSite();
  await tapSite('Play');
  await tapSite('Campaign');
  await tapSite('YES');
  await tapSite('Resume');
  await wait(() => siteButton('Pause game'), 'running browser battle');
  const storage = browser.contentWindow.Storage.prototype;
  const write = storage.setItem;
  storage.setItem = function (name, value) {
    if (name === key) throw new DOMException('Full', 'QuotaExceededError');
    write.call(this, name, value);
  };
  const before = localStorage.getItem(key);
  const opening = openGame();
  await wait(
    () => !site('#save-warning').hidden && button('Try again'),
    'handoff blocked by failed save',
  );
  assert(element('#panel-title').textContent === 'Keep your browser open', 'Missing save guidance');
  assert(siteButton('Resume') && element('#menu').hidden, 'The original game must keep ownership');
  assert(localStorage.getItem(key) === before, 'A failed handoff changed the checkpoint');
  storage.setItem = write;
  await click('Try again');
  await opening;
  assert(!siteButton('Resume'), 'The old window must stay inactive');
  await click('Play');
  await click('Campaign');
  await click('YES');
  await wait(() => button('Resume'), 'recover browser battle in the app');
  await click('Abort');
  await closeSite();
  assert(localStorage.getItem(key) === 'null', 'Stale pagehide revived an aborted battle');
  await log('Failed save, safe retry, paused recovery and stale window close passed');
  await closeGame();

  // An older page cannot answer a handoff. The installed app should wait for
  // the real lock and start on release, unless the player closes the app first.
  const name = 'knights-onrush-save-v2';
  const acquired = Promise.withResolvers();
  const release = Promise.withResolvers();
  const owner = navigator.locks.request(name, () => {
    acquired.resolve();
    return release.promise;
  });
  await acquired.promise;
  const pending = async () =>
    (await navigator.locks.query()).pending.filter((lock) => lock.name === name).length;
  document.querySelector('iframe').src = '/game/?mute=1';
  await wait(() => element('#panel-title')?.textContent === 'Opening your game…', 'queued handoff');
  assert((await pending()) === 1, 'Expected one waiting app');
  await closeGame();
  assert((await pending()) === 0, 'Closing a waiting app must cancel its request');
  const next = openGame();
  await wait(() => button('Try again'), 'older browser fallback');
  assert(element('#menu').hidden, 'A timeout must never grant ownership');
  release.resolve();
  await owner;
  await next;
  assert(button('Play'), 'The app must start automatically after the old page closes');
  await log('Closing a waiting app cancels its request and older clients release safely');
}
handoff().then(() => report({ done: true }), fail);
