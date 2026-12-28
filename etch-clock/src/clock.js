// When the time shows, and the suction behind each of the 28 segments.
import { PUMP, suction, SHOW, GLYPHS } from './config.js';

export const digitsOf = (date, h24) => {
  const h = date.getHours(), m = String(date.getMinutes()).padStart(2, '0');
  return (h24 ? String(h).padStart(2, '0') : String(h % 12 || 12).padStart(2, ' ')) + m;
};
export const maskOf = text => [...text].reduce((m, c, i) => m | (GLYPHS[c] << (7 * i)), 0);

export function createClock(settings, now = () => new Date()) {
  const p = new Float32Array(28), x = new Float32Array(28), state = new Array(28).fill('flat'), t = new Float32Array(28);
  // no two valves are quite alike: fixed small differences in rate
  const rate = Array.from({ length: 28 }, (_, i) => 1 + PUMP.spread * Math.sin(i * 12.9898 + 4.1));
  let mask = 0, until = -1, clock = 0, slot = null, text = '', queued = false;

  const set = next => {
    const wait = mask & ~next ? PUMP.turn : 0;
    for (let i = 0; i < 28; i++) {
      const on = next >>> i & 1, was = mask >>> i & 1;
      if (on !== was) { state[i] = on ? 'sink' : 'leak'; t[i] = on ? -wait : 0; }
    }
    mask = next;
  };
  const show = () => { text = digitsOf(now(), settings.h24); set(maskOf(text)); until = clock + SHOW.hold + 1; };
  const flat = () => p.every(v => v === 0);

  return {
    pressure: p,
    get text() { return mask ? text : ''; },
    get mask() { return mask; },
    showNow() { if (mask) until = clock + SHOW.hold + 1; else queued = true; },
    refresh() { if (mask) { text = digitsOf(now(), settings.h24); set(maskOf(text)); } },
    /** Advance by dt seconds. Returns true while any suction is changing. */
    advance(dt) {
      clock += dt;
      const s = Math.floor(now().getTime() / 1000 / SHOW.every);
      if (slot === null) { slot = s; queued = true; }
      if (s !== slot) { slot = s; queued = true; }
      if (settings.keep) {
        const want = digitsOf(now(), settings.h24);
        if (want !== text || !mask) { text = want; set(maskOf(want)); }
        until = clock + SHOW.hold; queued = false;
      } else {
        if (mask && clock > until) set(0);
        if (queued && !mask && flat()) { queued = false; show(); }
        else if (queued && mask) queued = false;
      }
      let busy = false;
      for (let i = 0; i < 28; i++) {
        t[i] += dt;
        const d = dt * rate[i];
        if (state[i] === 'sink' && t[i] <= 0) x[i] *= Math.exp(-d / PUMP.vent);
        else if (state[i] === 'sink') { x[i] += (1 - x[i]) * (1 - Math.exp(-d / PUMP.sink * (1 - Math.exp(-t[i] / PUMP.open)))); if (x[i] > 0.9995) { x[i] = 1; state[i] = 'held'; } }
        else if (state[i] === 'leak') { x[i] *= Math.exp(-d / PUMP.leak); if (t[i] * rate[i] > PUMP.leakFor) state[i] = 'vent'; }
        else if (state[i] === 'vent') { x[i] *= Math.exp(-d / PUMP.vent); if (x[i] < 2e-4) { x[i] = 0; state[i] = 'flat'; } }
        p[i] = suction(x[i]);
        if (state[i] !== 'held' && state[i] !== 'flat') busy = true;
      }
      return busy;
    },
  };
}
