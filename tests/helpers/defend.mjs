// Synthetic defender shared by the engine and browser progression tests.
export function defend(core, d) {
  let target = -1,
    right = -Infinity;
  for (let i = 0; i < 200; i++) {
    const p = 20 + i * 12;
    // Platforms launch explosive knights; catch those before they reach the castle.
    const catchable =
      [1, 4, 5, 10, 11].includes(d[p]) ||
      (d[p] === 3 && d[p + 3] === 10 && d[p + 1] > 150 && d[p + 2] > 0);
    if (catchable && d[p + 1] > 0 && d[p + 1] > right && !(d[p + 8] & 1)) {
      target = p;
      right = d[p + 1];
    }
  }
  if (target >= 0 && core.pickup(d[target + 1], d[target + 2])) {
    core.drag(d[target + 3] === 10 ? -100 : d[target + 1], -200);
    core.release();
  }
}
