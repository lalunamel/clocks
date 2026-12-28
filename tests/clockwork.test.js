import test from 'node:test';
import assert from 'node:assert/strict';
import { Clockwork, localTime } from '../src/clockwork.js';
import { timePose } from '../src/digits.js';
import { load, save, DEFAULTS, VERSION } from '../src/settings.js';
import { rng, utc, assertShows, Watch } from './helpers.js';

const T0 = 1_800_000_000 - 1_800_000_000 % 86400 + 9 * 3600 + 58 * 60 + 17.3;
const angles = (w, t) => w.tracks.map(k => k.at(t).a);
const shows = (w, t, format = w.format) => { const { h, m } = utc(t + 1e-3); return assertShows(angles(w, t), timePose(h, m, format), `at ${utc(t).h}:${utc(t).m}`); };

test('each minute the time is reached on the minute, in every arrangement and format', () => {
  for (const mode of ['elaborate', 'medium', 'minimal'])
    for (const format of [24, 12]) {
      const w = new Clockwork(T0, { mode, format, random: rng(3), clock: utc }), watch = new Watch(), names = new Set();
      let minute = Math.ceil(T0 / 60) * 60 + 60, seen = 0;
      for (let t = T0; t < T0 + 25 * 60; t += 0.1) {
        w.update(t);
        watch.see(t, w.state(t));
        names.add(w.name);
        if (t >= minute) {
          // exactly on the minute, and at rest
          assert.ok(w.state(minute).every(s => Math.abs(s.v) < 1e-3));
          shows(w, minute, format); seen++;
          minute += 60;
        }
      }
      assert.ok(seen >= 23);
      const want = { elaborate: 10, medium: 5, minimal: 0 }[mode];
      assert.equal([...names].filter(n => n !== 'direct' && n !== 'rest').length, want, `${mode} variety`);
    }
});

test('the time is held still between dances', () => {
  const w = new Clockwork(T0, { mode: 'medium', random: rng(5), clock: utc });
  const boundary = Math.ceil(T0 / 60) * 60 + 60;
  let t = T0;
  for (; t <= boundary; t += 0.05) w.update(t);
  w.update(t);
  assert.ok(!w.moving(boundary + 5));
  assert.ok(w.start - boundary > 15, 'at least 15 s of rest');
});

test('interruptions continue from the present angles and end on the right time', () => {
  const random = rng(11);
  const w = new Clockwork(T0, { mode: 'elaborate', random: rng(13), clock: utc }), watch = new Watch();
  let t = T0, events = 0;
  const modes = ['elaborate', 'medium', 'minimal'];
  while (events < 300) {
    const until = t + random() * (random() < 0.3 ? 0.6 : 25);
    for (; t < until; t += 1 / 30) { w.update(t); watch.see(t, w.state(t)); }
    w.update(t); watch.see(t, w.state(t));
    const kind = Math.floor(random() * 4);
    let asked = true;
    if (kind === 0) w.danceNow(t);
    else if (kind === 1) { const mode = modes[Math.floor(random() * 3)]; asked = mode !== w.mode; w.set(t, { mode }); }
    else if (kind === 2) w.set(t, { format: w.format === 24 ? 12 : 24 });
    else w.retarget(t);
    watch.see(t, w.state(t));
    // whatever was asked, the arrival shows the time that is current then
    shows(w, w.end);
    if (asked) assert.ok(w.end - t < 45, `takes ${w.end - t} s (${w.name}, ${w.mode})`);
    events++;
  }
});

test('after a gap or a clock change the motors start from where they stood', () => {
  const random = rng(17);
  const w = new Clockwork(T0, { random: rng(19), clock: utc });
  for (let k = 0; k < 100; k++) {
    const t = T0 + random() * 1e5 - 5e4, stood = angles(w, w.start + random() * (w.end - w.start));
    w.resume(t, stood);
    assert.deepEqual(angles(w, t), stood);
    assert.ok(w.state(t).every(s => s.v === 0));
    const watch = new Watch();
    for (let u = t; u < w.end + 0.1; u += 1 / 30) watch.see(u, w.state(u));
    shows(w, w.end);
  }
});

test('a plan that straddles a minute never shows a minute that has not begun', () => {
  for (let lead = 0.05; lead < 45; lead += 0.35) {
    const boundary = Math.ceil(T0 / 60) * 60 + 600;
    const w = new Clockwork(boundary - 200, { mode: 'elaborate', random: rng(23), clock: utc });
    w.danceNow(boundary - lead);
    shows(w, w.end);
  }
});

test('local time follows daylight saving', () => {
  process.env.TZ = 'Europe/Stockholm';
  const before = Date.UTC(2027, 2, 28, 0, 59, 30) / 1000;
  assert.deepEqual(localTime(before), { h: 1, m: 59 });
  assert.deepEqual(localTime(before + 60), { h: 3, m: 0 });
  const w = new Clockwork(before - 40, { mode: 'minimal', random: rng(2) });
  for (let t = before - 40; t <= before + 30; t += 0.1) w.update(t);
  assertShows(angles(w, before + 30), timePose(3, 0));
});

test('saved settings are discarded when the version changes', () => {
  const m = new Map(), store = { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) };
  save(store, { mode: 'elaborate', format: 12, edition: 'white' });
  assert.deepEqual(load(store), { mode: 'elaborate', format: 12, edition: 'white' });
  const [key] = m.keys();
  m.set(key, JSON.stringify({ version: VERSION + 'x', mode: 'elaborate' }));
  assert.deepEqual(load(store), DEFAULTS);
  assert.equal(m.size, 0);
});
