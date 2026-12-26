// Magnet pole shapes and the fields they make. Pure data and arithmetic: no DOM, no GPU (checked in node).
//
// A pole face is modelled as a sheet of magnetic "surface charge" of density 2 H0 (at coil current 1), the same pole
// strength for every shape, so a shape differs only in where that charge lies. The other end of the iron core carries the
// opposite charge 25 mm further back. Every table below is the field of unit H0 for the 14 mm magnet; finer grids look it up
// at distances divided by SCALE, which makes each shape shrink with the pitch.
import { RING_NOM } from './config.js';

const [RING_IN, RING_OUT] = RING_NOM;
// all lengths in mm on the 14 mm grid
export const SHAPES = {
  style: { name: 'Style default', tip: 'The magnet the chosen style was designed with: Ferrolic a 7 mm flat rod, Spiky a 6 mm pole in a weak steel cup.' },
  rod: { name: 'Plain rod', disc: 5, tip: 'A round iron rod of 5 mm radius, no return ring. Its field spreads far.' },
  pot: { name: 'Steel-cupped', disc: 3.6, ret: 1, noBack: true, tip: 'Pot magnet: all the flux returns through a steel cup round the pole, so the field stays close.' },
  wide: { name: 'Wide flat face', rect: [6.75, 6.75], tip: 'A square pole shoe 13.5 mm across, nearly touching its neighbours.' },
  tip: { name: 'Narrow tip', disc: 2.5, tip: 'A pole turned down to 2.5 mm radius. Same pole strength over less area: a weak, pointed field.' },
  ring: { name: 'Ring pole', annulus: [4, 7], tip: 'A hollow core: charge only between 4 and 7 mm radius.' },
  barH: { name: 'Bar, horizontal', rect: [6.5, 2.5], tip: 'A 13 x 5 mm bar pole lying along the row.' },
  barV: { name: 'Bar, vertical', rect: [2.5, 6.5], tip: 'A 13 x 5 mm bar pole standing up.' },
};
export const POLARITIES = {
  alike: { name: 'All alike', tip: 'Every magnet has the same pole towards the tank: neighbouring fields add in the gap and cancel sideways.' },
  alternate: { name: 'Checkerboard', tip: 'North and south alternate like a checkerboard: flux runs sideways from each magnet to its neighbours.' },
};
export const DEFAULT_SHAPE = 'style', DEFAULT_POLARITY = 'alike';

/** What to build for a shape: {kind:'radial', rings:[[r0, r1, density]], back} or {kind:'rect', a, b, back}.
 *  `style` takes the style's own disc radius and return fraction. */
export function geometry(shape, poleR, poleRet) {
  const s = SHAPES[shape] ?? SHAPES.style;
  if (s.rect) return { kind: 'rect', a: s.rect[0], b: s.rect[1], back: 1 };
  if (s.annulus) return { kind: 'radial', rings: [[s.annulus[0], s.annulus[1], 1]], back: 1 };
  const R = s.disc ?? poleR, ret = s.disc ? s.ret ?? 0 : poleRet, rings = [[0, R, 1]];
  // the return ring carries `ret` times the pole face's charge, spread over its own area
  if (ret) rings.push([RING_IN, RING_OUT, -ret * R * R / (RING_OUT ** 2 - RING_IN ** 2)]);
  return { kind: 'radial', rings, back: s.noBack ? 0 : 1 };
}

// ---- round poles: H (r, z) on r = 0..48 step .5, d (height above the face) = 1..40 step .5
export const RADIAL = { nr: 97, nd: 79 };
const tables = new Map();
export function radialTable(rings) {
  const id = JSON.stringify(rings);
  if (tables.has(id)) return tables.get(id);
  const { nr, nd } = RADIAL, t = new Float32Array(nr * nd * 2), NR = 24, NA = 48;
  for (let id = 0; id < nd; id++) {
    const d = 1 + id * 0.5;
    for (let ir = 0; ir < nr; ir++) {
      const r = ir * 0.5; let hr = 0, hz = 0;
      const ring = (r0, r1, q0) => {   // charge density q0 on r0..r1
        for (let a = 0; a < NR; a++) {
          const s = r0 + (a + 0.5) / NR * (r1 - r0), dA = q0 * s * ((r1 - r0) / NR) * (2 * Math.PI / NA);
          for (let b = 0; b < NA; b++) {
            const th = (b + 0.5) / NA * 2 * Math.PI, x = r - s * Math.cos(th), y = s * Math.sin(th);
            const q = dA / Math.pow(x * x + y * y + d * d, 1.5); hr += x * q; hz += d * q;
          }
        }
      };
      for (const [r0, r1, q0] of rings) ring(r0, r1, q0);
      t[(id * nr + ir) * 2] = hr / (2 * Math.PI); t[(id * nr + ir) * 2 + 1] = hz / (2 * Math.PI);
    }
  }
  tables.set(id, t);
  return t;
}

// ---- rectangular poles: closed form, H (x, y, z) on x, y = 0..45 step .75 and d = 1..40 step .75 (odd in x resp. y)
export const RECT = { n: 61, nd: 53, step: 0.75 };
/** Field of unit H0 of a uniformly charged rectangle of half-widths a, b at (x, y), height d > 0 above it. */
export function rectField(a, b, x, y, d) {
  let hx = 0, hy = 0, hz = 0;
  for (const s of [1, -1]) {
    const u = x - s * a, v = y - s * b, cx = Math.hypot(u, d), cy = Math.hypot(v, d);
    // integrating (x-x')/r^3 over x' leaves 1/r at the two edges; over y' that is an asinh
    hx += s * (Math.asinh((y + b) / cx) - Math.asinh((y - b) / cx));
    hy += s * (Math.asinh((x + a) / cy) - Math.asinh((x - a) / cy));
    // the solid angle of the rectangle, corner by corner
    for (const s2 of [1, -1]) {
      const w = y - s2 * b;
      hz += s * s2 * Math.atan(u * w / (d * Math.sqrt(u * u + w * w + d * d)));
    }
  }
  const k = 1 / (2 * Math.PI);
  return [hx * k, hy * k, hz * k];
}
export function rectTable(a, b) {
  const id = `rect ${a},${b}`;
  if (tables.has(id)) return tables.get(id);
  const { n, nd, step } = RECT, t = new Float32Array(n * n * nd * 4);
  for (let k = 0; k < nd; k++) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    t.set(rectField(a, b, i * step, j * step, 1 + k * step), ((k * n + j) * n + i) * 4);
  }
  tables.set(id, t);
  return t;
}
