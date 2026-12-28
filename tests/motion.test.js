import test from 'node:test';
import assert from 'node:assert/strict';
import { Track, moveParts, stopParts, minTime, partsDuration, turn, VMAX, AMAX } from '../src/motion.js';
import { plan, CHOREOGRAPHIES, ARRANGEMENTS, HANDS } from '../src/choreo.js';
import { timePose } from '../src/digits.js';
import { rng, assertShows, Watch } from './helpers.js';

test('a move covers its distance in its time, within the motor limits', () => {
  for (const d of [0.001, 1, 22.5, 45, 90, 180, 359, 360, 720, -90, -540])
    for (const T of [undefined, minTime(d), minTime(d) * 1.01, minTime(d) * 3]) {
      const k = new Track(5, 10, moveParts(d, T));
      assert.ok(Math.abs(k.at(k.end).a - 10 - d) < 1e-9);
      assert.ok(Math.abs(k.end - 5 - Math.max(T ?? 0, minTime(d))) < 1e-9);
      const w = new Watch(), n = 2000;
      for (let i = 0; i <= n; i++) w.see(5 + (k.end - 5) * i / n, [k.at(5 + (k.end - 5) * i / n)]);
    }
  assert.equal(partsDuration(stopParts(0)), 0);
  assert.ok(Math.abs(partsDuration(stopParts(VMAX)) - 1.5 * VMAX / AMAX) < 1e-12);
});

test('turn: clockwise, anticlockwise, shortest', () => {
  assert.equal(turn(350, 10, 1), 20);
  assert.equal(turn(350, 10, -1), -340);
  assert.equal(turn(10, 350), -20);
  assert.equal(turn(-270, 90, 1), 0);
});

test('every choreography: bounded, continuous, all motors the same length, lands on the time', () => {
  assert.equal(ARRANGEMENTS.elaborate.length, 10);
  assert.equal(ARRANGEMENTS.medium.length, 5);
  const random = rng(7);
  let samples = 0;
  for (const name of ['direct', ...Object.keys(CHOREOGRAPHIES)])
    for (const sign of [1, -1])
      for (const calm of [false, true]) {
        const h = Math.floor(random() * 24), m = Math.floor(random() * 59);
        const from = random() < 0.5 ? timePose(h, m).flat() : Array.from({ length: HANDS }, () => random() * 1440 - 720);
        const goal = timePose(h, m + 1), p = plan(from, goal, name, { sign, calm });
        const tracks = from.map((a, i) => new Track(0, a, p.parts[i]));
        for (const k of tracks) assert.ok(Math.abs(k.end - p.duration) < 1e-6, `${name}: ${k.end} != ${p.duration}`);
        if (name !== 'direct') assert.ok(p.duration > 15 && p.duration < 45, `${name} lasts ${p.duration}`);
        const w = new Watch();
        for (let t = 0; t < p.duration + 0.1; t += 1 / 60) w.see(t, tracks.map(k => k.at(t)));
        samples += w.samples;
        assertShows(tracks.map(k => k.at(k.end).a), goal, name);
        assert.ok(tracks.every(k => k.at(k.end).v === 0));
      }
  assert.ok(samples > 10000);
});

test('minimal moves only the hands that have to', () => {
  const from = timePose(12, 34).flat(), p = plan(from, timePose(12, 35), 'direct');
  const moved = p.parts.map(parts => parts.some(x => x[1] || x[2]));
  for (let c = 0; c < 24; c++) if (c % 8 !== 6 && c % 8 !== 7) assert.ok(!moved[2 * c] && !moved[2 * c + 1], `clock ${c} moved`);
  assert.ok(moved.some(Boolean) && p.duration < 7);
});
