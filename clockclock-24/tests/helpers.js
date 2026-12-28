import assert from 'node:assert/strict';
import { VMAX, AMAX, turn } from '../src/motion.js';

export const rng = seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
/** A clock in UTC, so tests do not depend on where they run. */
export const utc = t => ({ h: Math.floor(t / 3600) % 24, m: Math.floor(t / 60) % 60 });

export function assertShows(angles, pairs, what = '') {
  for (let c = 0; c < 24; c++) {
    const is = (i, x) => Math.abs(turn(angles[i], x)) < 1e-6;
    const [a, b] = pairs[c], i = 2 * c;
    assert.ok((is(i, a) && is(i + 1, b)) || (is(i, b) && is(i + 1, a)),
      `${what}: clock ${c} shows ${angles[i].toFixed(3)}, ${angles[i + 1].toFixed(3)} not ${a}, ${b}`);
  }
}

/** Watches the motors sample by sample: within limits, and no jumps in angle or speed. */
export class Watch {
  constructor() { this.last = null; this.samples = 0; }
  see(t, state) {
    const dt = this.last ? t - this.last.t : 0;
    state.forEach((s, i) => {
      assert.ok(Math.abs(s.v) <= VMAX + 1e-6, `motor ${i} speed ${s.v} at ${t}`);
      assert.ok(Math.abs(s.acc) <= AMAX + 1e-6, `motor ${i} acceleration ${s.acc} at ${t}`);
      if (!this.last) return;
      const p = this.last.state[i];
      assert.ok(Math.abs(s.a - p.a) <= VMAX * dt + 1e-6, `motor ${i} jumped ${s.a - p.a} deg in ${dt} s at ${t}`);
      assert.ok(Math.abs(s.v - p.v) <= AMAX * dt + 1e-6, `motor ${i} speed jumped ${s.v - p.v} in ${dt} s at ${t}`);
    });
    this.last = { t, state }; this.samples++;
  }
}
