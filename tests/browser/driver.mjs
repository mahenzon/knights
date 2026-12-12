// Appended only to the loopback test build. Step the game's real clocks manually.
crypto.getRandomValues = (out) => out.fill(73);
clock.request = menuClock.request = () => 0;
window.campaignTest = {
  get screen() {
    return screen;
  },
  get level() {
    return mapView?.selected;
  },
  get run() {
    return run;
  },
  get levels() {
    return data.levels;
  },
  get upgrade() {
    return data.shop.items
      .filter(
        (i) =>
          i.inventoryIndex === 0 &&
          i.upgradeIndex > run.inventory[0] &&
          i.goldCost <= run.gold &&
          i.sacrificeCost <= run.sacrifices &&
          !run.config.disabledShopCategories.includes(i.category),
      )
      .sort((a, b) => b.upgradeIndex - a.upgradeIndex)[0];
  },
  settle() {
    for (let i = 0; i < 150 && menuClock.running; i++) menuClock.step();
    render();
  },
  play(maxTicks = Infinity, defendCastle = true) {
    const limit = Math.min(maxTicks, Math.ceil(run.config.durationSeconds * 60) + 510);
    let elapsed = 0;
    while (screen === 'game' && elapsed < limit) {
      if (!clock.running) throw Error('Battle clock stopped');
      if (defendCastle) defend(core, state());
      clock.step();
      elapsed++;
      if (elapsed % 300 === 0) render();
    }
    return elapsed;
  },
};
