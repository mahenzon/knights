import {
  assert,
  click,
  closeGame,
  element,
  fail,
  key,
  log,
  openGame,
  page,
  release,
  report,
  wait,
} from './harness.mjs';
const game = () => page().campaignTest;
const screen = async (name) => {
  await wait(() => game().screen === name, name);
  game().settle();
};
async function reopen(inBattle) {
  const checkpoint = JSON.parse(localStorage.getItem(key));
  await openGame();
  await click('Play');
  await click('Campaign');
  await click('YES');
  await screen(inBattle ? 'paused' : 'result');
  assert(
    JSON.stringify(game().run) === JSON.stringify(checkpoint.run),
    'Restored a different campaign state',
  );
  if (inBattle) await click('Resume');
}
async function loseFirstDay() {
  await click('Play');
  await wait(() => ['game', 'paused'].includes(game().screen), 'first battle');
  if (game().screen === 'paused') await click('Resume');
  game().play(Infinity, false);
  assert(game().screen === 'result' && game().run.phase === 'failed', 'Expected a natural loss');
  await click('Done');
  await screen('map');
  assert(game().level === 0 && localStorage.getItem(key) === 'null', 'Defeat must allow replay');
  assert(!localStorage.getItem('knights-completed'), 'Defeat cannot unlock a castle');
}
async function interruptDone() {
  const storage = page().Storage.prototype;
  const setItem = storage.setItem;
  const saved = localStorage.getItem(key);
  try {
    storage.setItem = function (name, value) {
      if (name === 'knights-completed') throw new DOMException('Full', 'QuotaExceededError');
      setItem.call(this, name, value);
    };
    await click('Done');
    assert(!element('#save-warning').hidden, 'Missing storage warning');
    assert(game().screen === 'result' && localStorage.getItem(key) === saved, 'Lost a pending win');
  } finally {
    storage.setItem = setItem;
  }
}
async function campaign() {
  let days = 0,
    ticks = 0,
    upgrades = 0,
    resumes = 0;
  for (const [label, difficulty] of [
    ['Easy', 'easy'],
    ['Medium', 'normal'],
    ['Hard', 'hard'],
  ]) {
    // Each difficulty starts with a new player profile in the disposable test origin.
    await closeGame();
    localStorage.clear();
    await openGame();
    await release('offline');
    await click('Options');
    await click(label);
    await click('Done');
    await click('Play');
    await click('Campaign');
    await screen('map');
    await loseFirstDay();
    const levels = game().levels;
    for (const [castle, level] of levels.entries()) {
      assert(game().level === castle, `Map did not advance to ${level.name}`);
      await click('Play');
      for (let day = 1; day <= level.dayCount; day++) {
        const name = `${difficulty} ${level.name} day ${day}`;
        await wait(() => ['game', 'paused'].includes(game().screen), name);
        if (game().screen === 'paused') await click('Resume');
        const run = game().run;
        assert(
          run.mode === 'campaign' &&
            run.level === castle &&
            run.difficulty === difficulty &&
            run.day === day,
          `${name} incorrect setup`,
        );
        if (day === 3) {
          ticks += game().play(180);
          await click('Pause game');
          await reopen(true);
          resumes++;
        }
        ticks += game().play();
        const final = day === level.dayCount;
        assert(
          game().screen === 'result' && game().run.phase === (final ? 'complete' : 'shop'),
          `${name} failed: ${game().screen} ${game().run.phase}`,
        );
        assert(
          JSON.parse(localStorage.getItem(key)).run.phase === game().run.phase,
          `${name} missing result`,
        );
        days++;
        if (final) {
          await reopen(false);
          resumes++;
          if (castle === 0) await interruptDone();
          await click('Done');
          assert(element('#save-warning').hidden, 'Successful retry must clear the warning');
          const completed = JSON.parse(localStorage.getItem('knights-completed'));
          assert(
            completed[`${difficulty}:${castle}`] && localStorage.getItem(key) === 'null',
            `${name} failed to commit`,
          );
          if (castle === levels.length - 1) {
            await screen('map-hint');
            assert(
              element('#castle-ui').getAttribute('aria-label').includes('defended all'),
              'Missing congratulations',
            );
            await click('OK');
          }
          await screen('map');
        } else {
          const item = game().upgrade;
          if (item || day === 1) {
            await click('Shop');
            await screen('shop');
            if (item) {
              await click(item.description);
              await click('YES');
              assert(game().run.inventory[0] === item.upgradeIndex, `${name} purchase failed`);
              upgrades++;
              await reopen(false);
              resumes++;
            } else {
              await click('EXIT');
            }
          }
          await click('Go Next');
        }
      }
      await log(`${label} ${level.name} passed (${days} days)`);
    }
    await click('Menu');
    await screen('menu');
  }
  assert(days === 579 && upgrades > 0 && resumes === 72 + upgrades, 'Incomplete campaign run');
  await log(JSON.stringify({ days, ticks, upgrades, resumes }));
}
campaign().then(() => report({ done: true }), fail);
