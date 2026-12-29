// Where and when the rain falls on the page, over one cycle of CYCLE seconds: it rains, rests, dries. No DOM, no GPU.
import { layout, resample } from './digits.js';

export const CYCLE = 60;
export const RAIN_END = 34, DRY_FROM = 43;

export function createRain(W, H, time, seed, dryFrom = DRY_FROM) {
  let s = seed >>> 0 || 1;
  const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  const L = layout(time, W, H), half = L.half;
  // places along the strokes, visited in an order that covers them evenly but looks like chance
  const spots = L.lines.flatMap(l => resample(l, 5));
  let walk = rnd(), dotTurn = 0;
  const spot = () => { if (rnd() < 0.55) return spots[Math.floor(rnd() * spots.length)]; walk = (walk + 0.6180339887) % 1; return spots[Math.floor(walk * spots.length)]; };
  const beads = [];                 // drops still sitting on the sheet
  let carry = 0, carryOut = 0, carryDot = 0;
  const add = (x, y, r, amount, life) => beads.push({ x, y, r, amount, life, age: 0, phase: rnd() * 6.3 });
  const area = W * H / 1.6e6;
  const data = new Float32Array(900 * 5);

  return {
    layout: L, beads, data,
    // t: seconds into the cycle. Returns how many entries of `data` to give the sheet this step.
    step(t, dt) {
      if (t < Math.min(RAIN_END, dryFrom - 6)) {
        const onset = Math.min(1, 0.25 + t / 7);
        carry += dt * 46 * onset * L.Dh / 495;
        while (carry >= 1) {
          carry--;
          const [x, y] = spot(), r = half * (0.3 + 0.34 * rnd() * rnd() + 0.12 * rnd());
          add(x + (rnd() - 0.5) * half * 0.85, y + (rnd() - 0.5) * half * 0.85, r, 1.05, 0.5 + rnd() * 0.6);
        }
        carryDot += dt * 3.2 * onset;
        while (carryDot >= 1) {
          carryDot--;
          const [x, y] = L.dots[dotTurn++ % 2];
          add(x + (rnd() - 0.5) * half, y + (rnd() - 0.5) * half, half * (0.55 + 0.3 * rnd()), 1.05, 0.8);
        }
        carryOut += dt * 9 * onset * area;
        while (carryOut >= 1) {
          carryOut--;
          const u = rnd();
          add(rnd() * W, rnd() * H, 3 + 4 * rnd() + 9 * u * u * u * u, 0.8, 0.5 + rnd() * 0.5);
        }
      }
      let n = 0;
      for (const b of beads) {
        b.age += dt;
        if (n + 5 <= data.length) { data[n++] = b.x; data[n++] = b.y; data[n++] = b.r; data[n++] = b.amount * dt / b.life; data[n++] = b.phase; }
      }
      for (let i = beads.length - 1; i >= 0; i--) if (beads[i].age >= beads[i].life - dt / 2) beads.splice(i, 1);
      return n / 5;
    },
  };
}
