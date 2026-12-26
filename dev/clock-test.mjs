// node dev/clock-test.mjs [grid] : controller tests against a toy fluid (volume follows the strongest nearby lit magnet).
// Without a grid: everything on 19x9, then the slug section again in a child process for each finer grid.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
const GRID_ARG = process.argv[2];
if (GRID_ARG) {                        // config.js reads the grid when it loads
  globalThis.location = { search: `?grid=${GRID_ARG}` };
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null } });
}
const { createClock, timeCells } = await import('../src/clock.js');
const { COLS, ROWS, NMAG, GRID } = await import('../src/config.js');

const VPB = 300, DT = 1 / 30;
const nb = i => {
  const r = (i / COLS) | 0, c = i % COLS, out = [];
  if (r > 0) out.push(i - COLS);
  if (r < ROWS - 1) out.push(i + COLS);
  if (c > 0) out.push(i - 1);
  if (c < COLS - 1) out.push(i + 1);
  return out;
};

// Fluid: moves towards a clearly stronger 4-neighbour; unheld fluid sags to the pool; a strong
// lit bottom-row magnet draws one blob's worth from the pool (a gentle current is enough in the real solver).
function toyFluid() {
  const v = new Float32Array(NMAG), drawing = new Float32Array(NMAG);
  return {
    v,
    step(I, dt) {
      const delta = new Float32Array(NMAG);
      for (let i = 0; i < NMAG; i++) {
        if (v[i] <= 0) continue;
        let best = i;
        for (const n of nb(i)) if (I[n] > I[best] && I[n] > I[i] + 0.35) best = n;
        if (best !== i && I[best] > 0.3 && I[i] >= 0.1) {   // barely held beside a strong coil: the blob divides
          const q = Math.max(0, v[i] - v[best]) / 2 * Math.min(1, dt * 10);
          delta[i] -= q; delta[best] += q;
        } else if (best !== i && I[best] > 0.3) {
          const q = v[i] * Math.min(1, dt * 18);
          delta[i] -= q; delta[best] += q;
        } else if (I[i] < 0.2 && i + COLS < NMAG) {   // (the bottom row is the pool: nothing sags out of it)
          const q = v[i] * Math.min(1, dt * 4);
          delta[i] -= q;
          if (i + COLS < NMAG) delta[i + COLS] += q;
        }
      }
      for (let i = 0; i < NMAG; i++) v[i] = Math.max(0, v[i] + delta[i]);
      // the bottom row is the pool: it takes back whatever is let go there, and a lift starts with one blob
      for (let i = NMAG - COLS; i < NMAG; i++) {
        if (I[i] > 0.15) v[i] = Math.min(VPB, v[i] + VPB * dt * 4);
        else v[i] *= 1 - dt * 3;
      }
    },
  };
}

function harness() {
  const clock = createClock({ volumePerBlob: VPB });
  const fluid = toyFluid();
  const prev = new Float32Array(NMAG);
  let last = new Map();
  const h = {
    clock, fluid, collisions: 0, maxSlew: 0, maxI: 0, time: 0,
    tick(feedback = true) {
      const I = clock.update(DT, feedback ? fluid.v : null);
      for (let i = 0; i < NMAG; i++) {
        assert.ok(I[i] >= 0 && I[i] <= 1.3 + 1e-6, `current out of range ${I[i]}`);
        h.maxI = Math.max(h.maxI, I[i]);
        h.maxSlew = Math.max(h.maxSlew, Math.abs(I[i] - prev[i]) / DT);
        prev[i] = I[i];
      }
      // collision: two carriers at one cell, or swapping cells
      const seen = new Map(), cur = new Map();
      for (const k of clock.state.carriers) {
        const at = k.r * COLS + k.c;
        if (seen.has(at)) h.collisions++;
        seen.set(at, k.id);
        cur.set(k.id, at);
      }
      for (const [id, at] of cur) {
        const was = last.get(id), other = seen.get(was);
        if (was !== undefined && was !== at && other !== undefined && other !== id && last.get(other) === at) h.collisions++;
      }
      last = cur;
      fluid.step(I, DT);
      h.time += DT;
    },
    /** run until idle and the fluid matches the target; returns seconds taken */
    settle(limit = 60) {
      const t0 = h.time;
      last = new Map();
      for (;;) {
        h.tick();
        if (!clock.state.moving && h.matches()) return h.time - t0;
        assert.ok(h.time - t0 < limit,
          `no convergence for ${clock.state.time}: missing ${h.missing()} stray ${h.stray()}`);
      }
    },
    missing: () => clock.targetCells().filter(c => fluid.v[c] < 0.45 * VPB),
    stray() {
      const t = new Set(clock.targetCells()), out = [];
      // the bottom row is the pool surface: leftovers there just sag back in
      for (let i = 0; i < NMAG - COLS; i++) if (!t.has(i) && fluid.v[i] > 0.3 * VPB) out.push(i);
      return out;
    },
    matches: () => !h.missing().length && !h.stray().length,
  };
  return h;
}

const fmt = m => `${String((m / 60) | 0).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
let seed = 1234;
const rnd = n => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;

assert.equal(timeCells('12:34').size, timeCells(' 12:34 ').size);
assert.ok(timeCells('9:05').size < timeCells('09:05').size);

if (!GRID_ARG) {
// 1) startup from an empty display, then all 1440 minute changes
{
  const h = harness();
  h.clock.setTime('00:00');
  console.log(`startup 00:00: ${h.settle().toFixed(1)} s`);
  const times = [], plans = [];
  for (let m = 1; m <= 1440; m++) {
    const t0 = performance.now();
    h.clock.setTime(fmt(m % 1440));
    plans.push(performance.now() - t0);
    times.push(h.settle());
  }
  times.sort((a, b) => a - b); plans.sort((a, b) => a - b);
  const q = (a, f) => a[Math.min(a.length - 1, (a.length * f) | 0)];
  console.log(`1440 minute changes: median ${q(times, .5).toFixed(1)} s, p99 ${q(times, .99).toFixed(1)} s, max ${q(times, 1).toFixed(1)} s`);
  console.log(`planning ms: median ${q(plans, .5).toFixed(1)}, p99 ${q(plans, .99).toFixed(1)}, max ${q(plans, 1).toFixed(1)}`);
  console.log(`jobs per clearance tier ${h.clock.stats.tiers}, top-ups ${h.clock.stats.topUps}, collisions ${h.collisions}, max I ${h.maxI.toFixed(2)}, max slew ${h.maxSlew.toFixed(2)}/s`);
  assert.equal(h.collisions, 0);
  assert.ok(h.maxSlew <= h.clock.options.slew + 1e-3);
}

// 2) random jumps, 12h blank digit, arbitrary patterns, retargeting mid-transition
{
  const h = harness();
  h.clock.setTime('12:00', { instant: true });
  for (const c of h.clock.targetCells()) h.fluid.v[c] = VPB;
  let max = 0;
  for (let n = 0; n < 300; n++) {
    h.clock.setTime(n % 3 ? fmt(rnd(1440)) : `${1 + rnd(12)}:${String(rnd(60)).padStart(2, '0')}`);
    max = Math.max(max, h.settle());
  }
  console.log(`300 random jumps: max ${max.toFixed(1)} s`);
  for (let n = 0; n < 300; n++) {
    h.clock.setTime(fmt(rnd(1440)));
    for (let k = rnd(120); k > 0; k--) h.tick();
  }
  h.clock.setTime('23:59');
  console.log(`300 interrupted transitions, then settled in ${h.settle().toFixed(1)} s`);
  max = 0;
  for (let n = 0; n < 60; n++) {
    h.clock.setPattern(Array.from({ length: 5 + rnd(45) }, () => rnd(NMAG - COLS)));
    max = Math.max(max, h.settle(90));
  }
  console.log(`60 random patterns: max ${max.toFixed(1)} s, collisions ${h.collisions}`);
  assert.equal(h.collisions, 0);
}

// 3) closed loop: stolen blobs come back; a dead fluid never livelocks
{
  const h = harness();
  h.clock.setTime('10:08');
  h.settle();
  for (let n = 0; n < 50; n++) {
    for (let k = 0; k < 90; k++) h.tick();
    const t = h.clock.targetCells();
    for (let k = 0; k <= rnd(5); k++) h.fluid.v[t[rnd(t.length)]] = 0;
    h.settle();
  }
  console.log(`50 blob thefts repaired, ${h.clock.stats.topUps} top-ups`);

  const dead = createClock({ volumePerBlob: VPB });
  dead.setTime('88:88');
  const zero = new Float32Array(NMAG);
  for (let t = 0; t < 600 / DT; t++) dead.update(DT, zero);
  const n = dead.stats.topUps, cells = dead.targetCells().length;
  console.log(`dead fluid, 10 min: ${n} top-ups over ${cells} cells`);
  assert.ok(n < cells * 10, 'retries must back off');
  dead.setTime('11:11');
  for (let t = 0; t < 30 / DT; t++) dead.update(DT, null);
  assert.ok(!dead.state.moving);
}
// 4) the gentler remedies: share between neighbours, sweep up droplets, and draw from the pool only if need be
{
  const h = harness();
  h.clock.setTime('12:34');
  h.settle();
  const run = seconds => { for (let k = 0; k < seconds / DT; k++) h.tick(); };
  const target = () => new Set(h.clock.targetCells());
  const inRange = () => h.clock.targetCells().every(c => h.fluid.v[c] >= 0.6 * VPB && h.fluid.v[c] <= 1.5 * VPB);
  const at = (r, c) => r * COLS + c;
  const used = () => ({ ...h.clock.stats.repairs });
  run(10);
  assert.ok(inRange(), 'starting picture');

  // balance: one blob has nearly all the fluid of two, its neighbour in the stroke almost none
  let before = used();
  h.fluid.v[at(5, 5)] = 1.9 * VPB; h.fluid.v[at(5, 6)] = 0.1 * VPB;
  run(12);
  assert.ok(inRange(), 'balanced');
  assert.ok(used().balance > before.balance, 'balance used');
  assert.equal(used().lift, before.lift, 'no draw needed to even out two neighbours');

  // split: a lone blob (the colon) with twice its share hands the excess to a free cell, which is then cleared
  before = used();
  h.fluid.v[at(2, 9)] = 2.1 * VPB;
  run(15);
  assert.ok(inRange(), 'split');
  assert.ok(used().split > before.split, 'split used');
  assert.equal(used().lift, before.lift);

  // sweep: droplets in unlit cells above the pool are collected
  before = used();
  const lit = target(), drops = [at(2, 4), at(3, 14), at(4, 8)].filter(c => !lit.has(c));
  assert.ok(drops.length >= 2);
  for (const c of drops) h.fluid.v[c] = 0.15 * VPB;
  run(15);
  assert.ok(used().sweep > before.sweep, 'sweep used');
  for (let i = 0; i < NMAG - COLS; i++) if (!lit.has(i)) assert.ok(h.fluid.v[i] <= h.clock.options.strayVolume, `stray left at ${i}: ${h.fluid.v[i]}`);
  assert.ok(inRange(), 'swept');

  // and then complete quiet: constant currents
  run(5);
  const still = Float32Array.from(h.clock.currents);
  for (let k = 0; k < 10 / DT; k++) { h.tick(); assert.deepEqual(h.clock.currents, still); }

  // a new time in the middle of a repair
  h.fluid.v[at(5, 5)] = 2 * VPB; h.fluid.v[at(5, 6)] = 0;
  run(0.6);
  h.clock.setTime('12:35');
  h.settle();
  console.log(`share, sweep and interrupt tests: repairs ${JSON.stringify(used())}`);
}
}
// 5) slug mode: routes are walks between neighbouring magnets, every newly lit cell is claimed by exactly one slug, coil
// currents stay in range and slew-limited, and at rest exactly the target is lit. (The fluid itself is tested on the GPU.)
{
  const clock = createClock({ mode: 'slug' }), prev = new Float32Array(NMAG), o = clock.options;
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
  console.log(`slug mode: first picture ${first.toFixed(1)} s, changes at most ${longest.toFixed(1)} s, planning at most ${maxPlan.toFixed(0)} ms`);
  // interrupted at random, then settled
  for (let n = 0; n < 200; n++) { clock.setTime(fmt(rnd(1440))); for (let k = rnd(90); k > 0; k--) tick(null); }
  lit.clear();
  clock.setTime('23:59');
  for (let t = 0; clock.state.moving; t += DT) { tick(null); assert.ok(t < 20, 'interrupted: never finishes'); }
  for (const c of clock.targetCells()) assert.ok(clock.currents[c] > 0.5);
  // a dead fluid never livelocks
  const dead = createClock({ mode: 'slug' }), zero = new Float32Array(NMAG);
  dead.setTime('88:88');
  for (let t = 0; t < 120 / DT; t++) dead.update(DT, zero);
  assert.ok(!dead.state.moving, 'gives up on a dead fluid');
  assert.ok(dead.stats.topUps <= 3 * dead.targetCells().length, 'retries must stop');
}
if (!GRID_ARG) {
// 6) movement settings at their extremes: currents stay finite and in range, every plan ends, and with the defaults back
// the controller lights exactly the target again
{
  const clock = createClock({ mode: 'slug' }), dflt = { ...clock.options };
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
// 7) magnet shapes (src/magnets.js)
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
  // 'style' is the style's own disc; a pot magnet carries no net charge (and has no back pole)
  assert.deepEqual(geometry('style', 7, 0), { kind: 'radial', rings: [[0, 7, 1]], back: 1 });
  const pot = geometry('pot', 7, 0);
  assert.ok(Math.abs(pot.rings.reduce((s, [r0, r1, q]) => s + q * (r1 * r1 - r0 * r0), 0)) < 1e-9 && pot.back === 0);
  console.log('magnet shape tests passed');
}
// 8) the fluid recipe (src/fluid.js): exact at its anchors, monotone, saturating
{
  const { CONCENTRATION, atConcentration, withSurfactant, thickening } = await import('../src/fluid.js');
  const { STYLES } = await import('../src/styles.js');
  const { DEFAULTS } = await import('../src/config.js');
  for (const style in STYLES) {
    const base = { ...DEFAULTS, ...STYLES[style].params }, c0 = CONCENTRATION[style];
    assert.equal(base.conc, c0, `${style}: its concentration is the anchor`);
    for (const [k, v] of Object.entries({ ...atConcentration(base, c0, c0), ...withSurfactant(base, 1) })) assert.equal(v, base[k], `${style} ${k} at the anchor`);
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
if (GRID_ARG) console.log(`${GRID} slug tests passed`);
else {
  for (const g of ['25x12', '31x15']) process.stdout.write(execFileSync(process.execPath, [process.argv[1], g]));
  console.log('all clock tests passed');
}
