const frame = document.querySelector('iframe');
const report = (body) => fetch('/report', { method: 'POST', body: JSON.stringify(body) });
const log = (message) => report({ log: message });
const fail = (error) => report({ error: error?.stack ?? String(error) });
const assert = (ok, message) => {
  if (!ok) throw Error(message);
};
const wait = async (test, label) => {
  const end = performance.now() + 20000;
  while (!test()) {
    if (performance.now() > end)
      throw Error(
        'Timed out waiting for ' +
          label +
          ' / ' +
          element('#panel-title')?.textContent +
          ' / ' +
          element('#offline')?.textContent,
      );
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};
const page = () => frame.contentWindow;
const element = (selector) => frame.contentDocument?.querySelector(selector);
const button = (label) =>
  [...frame.contentDocument.querySelectorAll('button')].find(
    (b) =>
      (b.textContent === label || b.getAttribute('aria-label') === label) &&
      b.getClientRects().length,
  );
async function click(label) {
  await wait(() => button(label), label);
  page().focus();
  button(label).click();
}
async function release(v) {
  const response = await fetch(`/release?v=${v}`, { method: 'POST' });
  assert(response.ok, `Cannot serve release ${v}`);
}
async function closeGame() {
  frame.src = 'about:blank';
  await wait(() => page().location.href === 'about:blank', 'close old game');
}
const key = 'knights-onrush-save-v2-campaign';
async function openGame(version = 'initial', sound = false) {
  const before = frame.contentDocument;
  frame.src = sound ? '/game/' : '/game/?mute=1';
  await wait(
    () => frame.contentDocument !== before && element('html')?.dataset.release === version,
    `launch ${version}`,
  );
  await menuReady();
}
async function menuReady() {
  await wait(
    () => element('#offline')?.textContent === 'Ready offline' && !element('#menu')?.hidden,
    'cached menu',
  );
  page().addEventListener('error', (e) => fail(e.error || e.message));
  page().addEventListener('unhandledrejection', (e) => fail(e.reason));
  page().focus();
}
window.addEventListener('error', (e) => fail(e.error || e.message));
window.addEventListener('unhandledrejection', (e) => fail(e.reason));

export {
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
};
