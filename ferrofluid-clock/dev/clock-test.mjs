// node dev/clock-test.mjs [grid] : controller tests (coil currents only; the fluid itself is tested on the GPU).
// Without a grid: everything on 19x9, then the transport section again in a child process for each finer grid.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
const GRID_ARG = process.argv[2];
if (GRID_ARG) {                        // config.js reads the grid when it loads
  globalThis.location = { search: `?grid=${GRID_ARG}` };
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null } });
}
const { createClock, timeCells } = await import('../src/clock.js');
const { COLS, ROWS, NMAG, GRID } = await import('../src/config.js');

const DT = 1 / 30;
const fmt = m => `${String((m / 60) | 0).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
let seed = 1234;
const rnd = n => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;

assert.equal(timeCells('12:34').size, timeCells(' 12:34 ').size);
assert.ok(timeCells('9:05').size < timeCells('09:05').size);

// 1) transport: routes are walks between neighbouring magnets, every newly lit cell is claimed by exactly one slug, coil
// currents stay in range and slew-limited, and at rest exactly the target is lit. (The fluid itself is tested on the GPU.)
{
  const clock = createClock(), prev = new Float32Array(NMAG), o = clock.options;
  const next4 = (a, b) => Math.abs(((a / COLS) | 0) - ((b / COLS) | 0)) + Math.abs(a % COLS - b % COLS) === 1;
  const tick = v => {
    const I = clock.update(DT, v);
    for (let i = 0; i < NMAG; i++) {
      assert.ok(I[i] >= 0 && I[i] <= 1.3 + 1e-6, `current out of range ${I[i]}`);
      assert.ok(Math.abs(I[i] - prev[i]) <= o.slew * DT + 1e-4, 'slew');
      prev[i] = I[i];
    }
  };
  const lit = new Set();
  let longest = 0, maxPlan = 0;
  const change = (str, limit) => {
    const t0 = performance.now();
    clock.setTime(str);
    maxPlan = Math.max(maxPlan, performance.now() - t0);
    const target = new Set(clock.targetCells()), claimed = [];
    for (const j of clock.jobs()) {
      for (let k = 1; k < j.path.length; k++) assert.ok(next4(j.path[k - 1], j.path[k]), `${str}: route jumps`);
      for (const c of j.claim) { assert.ok(j.path.includes(c) && target.has(c), `${str}: bad claim`); claimed.push(c); }
    }
    for (const c of target) if (!lit.has(c)) assert.ok(claimed.includes(c), `${str}: cell ${c} gets no fluid`);
    let t = 0;
    while (clock.state.moving) { tick(null); assert.ok((t += DT) < limit, `${str}: never finishes`); }
    for (let k = 0; k < 15; k++) tick(null);
    for (let i = 0; i < NMAG; i++) assert.equal(clock.currents[i] > 0, target.has(i), `${str}: coil ${i} at rest is ${clock.currents[i]}`);
    lit.clear(); for (const c of target) lit.add(c);
    longest = Math.max(longest, t);
  };
  change('12:34', 9);
  const first = longest;
  longest = 0;
  for (let m = 0; m <= 1440; m++) change(fmt((755 + m) % 1440), 12);
  for (const [a, b] of [['12:59', ' 1:00'], ['09:59', '10:00'], ['12:34', '20:00']]) { change(a, 14); change(b, 14); }
  console.log(`transport: first picture ${first.toFixed(1)} s, changes at most ${longest.toFixed(1)} s, planning at most ${maxPlan.toFixed(0)} ms`);
  // interrupted at random, then settled
  for (let n = 0; n < 200; n++) { clock.setTime(fmt(rnd(1440))); for (let k = rnd(90); k > 0; k--) tick(null); }
  lit.clear();
  clock.setTime('23:59');
  for (let t = 0; clock.state.moving; t += DT) { tick(null); assert.ok(t < 20, 'interrupted: never finishes'); }
  for (const c of clock.targetCells()) assert.ok(clock.currents[c] > 0.5);
  // a dead fluid never livelocks
  const dead = createClock(), zero = new Float32Array(NMAG);
  dead.setTime('88:88');
  for (let t = 0; t < 120 / DT; t++) dead.update(DT, zero);
  assert.ok(!dead.state.moving, 'gives up on a dead fluid');
  assert.ok(dead.stats.topUps <= 3 * dead.targetCells().length, 'retries must stop');
}
if (!GRID_ARG) {
// 2) movement settings at their extremes: currents stay finite and in range, every plan ends, and with the defaults back
// the controller lights exactly the target again
{
  const clock = createClock(), dflt = { ...clock.options };
  const tick = () => { for (const v of clock.update(DT, null)) assert.ok(v >= 0 && v <= 1.3 + 1e-6, `current ${v}`); };
  const finish = limit => { for (let t = 0; clock.state.moving; t += DT) { tick(); assert.ok(t < limit, 'never finishes'); } for (let k = 0; k < 15; k++) tick(); };
  for (const o of [{ span: 1 }, { span: 6 }, { maxClaim: 1 }, { maxClaim: 12 }, { fallFrom: 0, fallBy: 0.4 }, { fallFrom: 2, fallBy: 2.4 }, { launchGap: 4 },
    { slew: 260 }, { slew: 2.15 }, { hopTime: 0.2 }, { hopTime: 2.5 }, { span: 6, hopTime: 0.2, slew: 2.15, maxClaim: 12, launchGap: 0.1, fallFrom: 0, fallBy: 0.4 }]) {
    Object.assign(clock.options, dflt, o);
    clock.setTime('12:34'); finish(400);
    clock.setTime('20:08');
    if (o.launchGap) {
      const lifts = clock.jobs().filter(j => j.lift).map(j => j.s0).sort((a, b) => a - b);
      for (let k = 1; k < lifts.length; k++) assert.ok((lifts[k] - lifts[k - 1]) * clock.options.hopTime >= o.launchGap - 1e-6, 'launch gap');
    }
    for (let k = 0; k < 40; k++) tick();
    Object.assign(clock.options, dflt);          // put back in the middle of a plan
    clock.setTime('09:41'); finish(30);
    const target = new Set(clock.targetCells());
    for (let i = 0; i < NMAG; i++) assert.equal(clock.currents[i] > 0, target.has(i), `${JSON.stringify(o)}: coil ${i} at ${clock.currents[i]}`);
  }
  console.log('movement settings tests passed');
}
// 3) magnet shapes (src/magnets.js)
{
  const { SHAPES, geometry, radialTable, rectTable, rectField, RADIAL, RECT } = await import('../src/magnets.js');
  // the closed form of a bar pole against a direct sum over its surface charge
  const a = 6.5, b = 2.5, N = 600, dA = 4 * a * b / (N * N);
  for (const [x, y, d] of [[0, 0, 3], [4, 1, 3], [-8, 4, 5], [20, -3, 10]]) {
    const h = [0, 0, 0];
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      const dx = x + a - (i + 0.5) * 2 * a / N, dy = y + b - (j + 0.5) * 2 * b / N, q = dA / (dx * dx + dy * dy + d * d) ** 1.5;
      h[0] += dx * q; h[1] += dy * q; h[2] += d * q;
    }
    rectField(a, b, x, y, d).forEach((v, k) => assert.ok(Math.abs(v - h[k] / (2 * Math.PI)) < 1e-4, `bar field ${x},${y},${d}: ${v} ${h[k]}`));
  }
  for (const shape in SHAPES) {
    const g = geometry(shape, 7, 0);
    const t = g.kind === 'rect' ? rectTable(g.a, g.b) : radialTable(g.rings);
    assert.equal(t.length, g.kind === 'rect' ? RECT.n * RECT.n * RECT.nd * 4 : RADIAL.nr * RADIAL.nd * 2);
    assert.ok(t.every(Number.isFinite), `${shape}: table not finite`);
  }
  // 'style' is the parameters' own disc; a pot magnet carries no net charge (and has no back pole)
  assert.deepEqual(geometry('style', 7, 0), { kind: 'radial', rings: [[0, 7, 1]], back: 1 });
  const pot = geometry('pot', 7, 0);
  assert.ok(Math.abs(pot.rings.reduce((s, [r0, r1, q]) => s + q * (r1 * r1 - r0 * r0), 0)) < 1e-9 && pot.back === 0);
  console.log('magnet shape tests passed');
}
// 4) the fluid recipe (src/fluid.js): exact at its anchors, monotone, saturating
{
  const { CONCENTRATION, atConcentration, withSurfactant, thickening } = await import('../src/fluid.js');
  const { STYLE } = await import('../src/styles.js');
  const { DEFAULTS } = await import('../src/config.js');
  {
    const base = { ...DEFAULTS, ...STYLE.params }, c0 = CONCENTRATION;
    assert.equal(base.conc, c0, 'its concentration is the anchor');
    for (const [k, v] of Object.entries({ ...atConcentration(base, c0, c0), ...withSurfactant(base, 1) })) assert.equal(v, base[k], `${k} at the anchor`);
    let was = atConcentration(base, 0.5, c0);
    for (let c = 1; c <= 8; c += 0.5) {
      const now = atConcentration(base, c, c0);
      for (const k of ['Ms', 'muR', 'rho', 'nu']) assert.ok(Number.isFinite(now[k]) && now[k] > was[k], `${k} rises with concentration`);
      assert.ok(Math.abs(now.Ms / c - base.Ms / c0) < 1e-9 && Math.abs(3 * (now.muR - 1) / now.Ms - 3 * (base.muR - 1) / base.Ms) < 1e-12);
      was = now;
    }
    const s = [0, 1, 2, 3, 4, 5].map(k => withSurfactant(base, k));
    for (let k = 1; k < 6; k++) assert.ok(s[k].sigma < s[k - 1].sigma && s[k].contactAngle < s[k - 1].contactAngle);
    assert.ok(s[5].sigma > 0.6 * base.sigma && s[4].sigma - s[5].sigma < s[0].sigma - s[1].sigma);
  }
  assert.ok(thickening(0) === 1 && thickening(0.08) > 1.5);
  console.log('fluid recipe tests passed');
}
}
if (GRID_ARG) console.log(`${GRID} transport tests passed`);
else {
  for (const g of ['25x12', '31x15']) process.stdout.write(execFileSync(process.execPath, [process.argv[1], g]));
  console.log('all clock tests passed');
}
