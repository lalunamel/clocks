// What happens during one colour's minute: which drops fall where, and how calm or stirred the water is.
import { CYCLE } from './config.js';

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Points spaced evenly along the strokes.
export function along(strokes, spacing, rand) {
  const out = [];
  for (const s of strokes) {
    const len = s.slice(1).reduce((t, p, i) => t + Math.hypot(p[0] - s[i][0], p[1] - s[i][1]), 0);
    const n = Math.max(1, Math.round(len / spacing));
    const closed = Math.hypot(s[0][0] - s.at(-1)[0], s[0][1] - s.at(-1)[1]) < 1e-4;
    const count = len < spacing * 0.3 ? 1 : closed ? n : n + 1;
    for (let k = 0; k < count; k++) {
      let d = count === 1 ? 0 : len * k / n, i = 1;
      for (; i < s.length - 1; i++) {
        const l = Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]);
        if (d <= l) break;
        d -= l;
      }
      const l = Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]) || 1;
      out.push([s[i - 1][0] + (s[i][0] - s[i - 1][0]) * d / l, s[i - 1][1] + (s[i][1] - s[i - 1][1]) * d / l]);
    }
  }
  for (let i = out.length - 1; i > 0; i--) { const j = rand() * (i + 1) | 0; [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}

export function drops(lay, aspect, seed) {
  const rand = rng(seed), list = [], h = lay.half;
  const jit = a => (rand() - 0.5) * a;
  const add = (t, x, y, r, dur, push, curl) => list.push({ t, x, y, r, dur, push, curl, seed: rand() * 100 });

  // forming: two passes along the strokes
  const first = along(lay.strokes, h * 1.7, rand);
  first.forEach((p, i) => add(0.2 + 4.6 * i / first.length + jit(0.3), p[0] + jit(h * 0.5), p[1] + jit(h * 0.5), h * (0.68 + rand() * 0.25), 0.9, 0.12, 0.4));
  const second = along(lay.strokes, h * 2.4, rand);
  second.forEach((p, i) => add(4.0 + 4.5 * i / second.length + jit(0.3), p[0] + jit(h * 0.6), p[1] + jit(h * 0.6), h * (0.48 + rand() * 0.28), 0.8, 0.08, 0.5));
  // the two dots of the colon are small, so they get their own drops
  for (const s of lay.strokes.filter(s => s.length === 2 && Math.abs(s[1][1] - s[0][1]) < 0.002))
    for (let k = 0; k < 3; k++) add(1 + k * 5 + jit(1), s[0][0] + jit(h * 0.4), s[0][1] + jit(h * 0.4), h * 0.9, 0.9, 0.04, 0.2);
  // a few fresh drops keep the strokes alive while they are read
  const third = along(lay.strokes, h * 4.5, rand);
  third.forEach((p, i) => add(9 + 15 * i / third.length + jit(0.5), p[0] + jit(h), p[1] + jit(h), h * (0.35 + rand() * 0.25), 1.0, 0.05, 0.5));
  // stray rain
  const clear = ([x, y]) => lay.segs.every(s => Math.hypot(x - s[0], y - s[1]) > h * 5);
  for (let i = 0; i < 16; i++) {
    const p = [rand() * aspect, rand()];
    if (clear(p)) add(2 + i * 1.6 + jit(1), p[0], p[1], 0.006 + rand() * 0.009, 0.8, 0.5, 0.35);
  }

  // the rain that fills the tank: jittered grids, so nowhere is left out
  const wave = (t0, t1, cell, rad, push) => {
    const nx = Math.ceil(aspect / cell), ny = Math.ceil(1 / cell), spots = [];
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++)
      spots.push([(i + 0.5 + jit(0.9)) * aspect / nx, (j + 0.5 + jit(0.9)) / ny]);
    for (let i = spots.length - 1; i > 0; i--) { const j = rand() * (i + 1) | 0; [spots[i], spots[j]] = [spots[j], spots[i]]; }
    spots.forEach((p, i) => add(t0 + (t1 - t0) * i / spots.length + jit(0.4), p[0], p[1], rad * (0.75 + rand() * 0.5), 1.4, push, 1));
  };
  wave(33, 46, 0.17, 0.028, 0.7);
  wave(43, 53, 0.14, 0.060, 0.5);
  wave(49.5, 56.5, 0.13, 0.105, 0.3);
  return list.sort((a, b) => a.t - b.t);
}

const ramp = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// u = tank seconds into the cycle
export function water(u) {
  return {
    steer: ramp(0, 1.5, u) * (1 - 0.45 * ramp(8, 14, u)) * (1 - ramp(24, 40, u)),   // hidden flow along the strokes
    stir: 0.04 + 0.22 * ramp(20, 40, u) + 0.74 * ramp(40, 55, u),       // large currents
    fine: 1 - 0.7 * ramp(7, 12, u) + 0.2 * ramp(30, 40, u) - 0.25 * ramp(40, 58, u),                                    // small curls
    diffuse: 0.01 + 0.05 * ramp(14, 34, u) + 0.5 * ramp(34, 48, u) + 3 * ramp(48, 58, u),
    spread: 1 + 1.5 * ramp(34, 50, u) + 5 * ramp(50, 58, u),            // blur reach in texels
    damp: 0.35 + 2.5 * (1 - ramp(0, 3, u)) + 1.2 * ramp(5, 9, u) * (1 - ramp(20, 34, u)),   // the water settles to be read
    settle: ramp(CYCLE - 8, CYCLE - 0.5, u),                            // evens out what rain and blur left
  };
}
