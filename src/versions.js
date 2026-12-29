// The selectable versions. "shares" versions paint pigment that covers (v1); "amount" versions drop concentrated
// dye that colours the water more the longer it spreads, so no further drops are needed.
import { CYCLE } from './config.js';
import { drops, water, rng, along } from './schedule.js';

const ramp = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const length = s => s.slice(1).reduce((t, p, i) => t + Math.hypot(p[0] - s[i][0], p[1] - s[i][1]), 0);

// thin water, spreading dye; `o` sets how lively it is
const thin = o => u => {
  const free = ramp(14, 34, u);   // gentle while the time is read, then let go
  return {
    steer: ramp(0, 1.5, u) * (1 - ramp(16, 28, u)),
    stir: o.stir * (0.14 + 0.86 * free) * (1 - 0.3 * ramp(52, 60, u)),
    fine: 0.12 + 0.5 * free,
    damp: 0.2 + 2.5 * (1 - ramp(0, 2, u)) + o.calm * ramp(3, 7, u) * (1 - free),
    vort: o.vort * (0.15 + 0.85 * free),
    front: o.front * (0.2 + 0.8 * free),
    diffuse: o.diffuse * (0.05 + 0.12 * ramp(8, 22, u) + 0.45 * ramp(24, 40, u) + 5 * ramp(44, 54, u)),
    spread: 1.5 + 1 * ramp(12, 28, u) + 4 * ramp(28, 42, u) + 32 * ramp(42, 54, u),
    // how strongly a given amount of dye colours the water
    tint: 0.18 * (6 / 0.18) ** ramp(26, 56, u),
    settle: ramp(CYCLE - 10, CYCLE - 0.5, u),
    maxSpeed: 0.4,
  };
};

// concentration that gives the tank a mean amount of 1 once everything has spread
const strength = (list, aspect) => {
  const area = list.reduce((s, d) => s + (d.path ? length(d.path) * 2 * d.r : Math.PI * d.r * d.r * 0.85), 0);
  for (const d of list) d.conc = aspect / area;
  return list.sort((a, b) => a.t - b.t);
};

// a few separate drops along the strokes
const falling = o => (lay, aspect, seed) => {
  const rand = rng(seed), h = lay.half, jit = a => (rand() - 0.5) * a;
  const pts = along(lay.strokes, h * o.spacing, rand);
  return strength(pts.map((p, i) => ({
    t: 0.2 + o.over * i / pts.length + jit(0.3), x: p[0] + jit(h * 0.4), y: p[1] + jit(h * 0.4),
    r: h * o.r * (0.85 + rand() * 0.3), dur: o.dur, push: o.push, curl: o.curl, seed: rand() * 100,
  })), aspect);
};

// a dropper drawn once along each stroke
const poured = (lay, aspect, seed) => {
  const rand = rng(seed), h = lay.half;
  const order = lay.strokes.map((s, i) => [s[0][0], i]).sort((a, b) => a[0] - b[0]).map(([, i]) => lay.strokes[i]);
  return strength(order.map((s, i) => {
    const long = length(s) > h;
    return {
      t: 0.2 + 3.2 * i / order.length + rand() * 0.3, x: s[0][0], y: s[0][1], path: long ? s : null,
      r: h * (long ? 0.55 : 1.0), dur: long ? 0.8 + length(s) * 3.2 : 0.9, push: 0.1, curl: 1.1, seed: rand() * 100, waver: long ? h * 0.55 : 0,
    };
  }), aspect);
};

export const VERSIONS = [
  { id: 1, name: 'Ink drops', kind: 'shares', drops, water },
  { id: 2, name: 'Food colour', kind: 'amount', drops: falling({ spacing: 3.3, r: 0.85, over: 4, dur: 1.1, push: 0.08, curl: 0.45 }),
    water: thin({ stir: 0.8, calm: 1.6, vort: 0.45, front: 0.6, diffuse: 0.55 }) },
  { id: 3, name: 'Big drops', kind: 'amount', drops: falling({ spacing: 4.8, r: 1.15, over: 3.5, dur: 1.6, push: 0.15, curl: 0.9 }),
    water: thin({ stir: 1.0, calm: 1.0, vort: 0.8, front: 1.0, diffuse: 0.75 }) },
  { id: 4, name: 'Poured', kind: 'amount', drops: poured, water: thin({ stir: 1.1, calm: 0.5, vort: 1.0, front: 1.3, diffuse: 0.65 }) },
];
