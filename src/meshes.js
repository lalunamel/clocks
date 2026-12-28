// Geometry, in millimetres. Clock parts are in the clock's own axes (centre of the face plane, z towards the viewer).
import { FACE, GRID, LEAN } from './config.js';

const H = FACE.size / 2;
/** Square ring swept from a profile of [inset from the outer edge, z, normal out, normal z]. Vertices: pos, normal, along. */
export function frameMesh() {
  const { depth, lip } = FACE, r = 0.9, P = [];
  const arc = (cx, cz, a0, a1) => { for (let k = 0; k <= 5; k++) { const a = a0 + (a1 - a0) * k / 5; P.push([cx - r * Math.cos(a), cz + r * Math.sin(a), Math.cos(a), Math.sin(a)]); } };
  P.push([lip, -depth, 0, -1], [r, -depth, 0, -1]); arc(r, -depth + r, -Math.PI / 2, 0); arc(r, -r, 0, Math.PI / 2);
  arc(lip - r, -r, Math.PI / 2, Math.PI); P.push([lip, -8, -1, 0]);
  const v = [], idx = [];
  for (let s = 0; s < 4; s++) {
    const c = [1, 0, -1, 0][s], n = [0, 1, 0, -1][s], base = v.length / 7;
    for (const [i, z, no, nz] of P) for (const e of [-1, 1]) {      // the ends meet in a mitre
      const o = H - i, l = e * o; v.push(c * o - n * l, n * o + c * l, z, c * no, n * no, nz, l);
    }
    for (let k = 0; k < P.length - 1; k++) { const a = base + 2 * k; idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3); }
  }
  return { v: new Float32Array(v), idx: new Uint32Array(idx) };
}

/** Sheet: a grid over the digit block, its outer ring pulled out to the edge of the face, so there is no seam. */
export function sheetMesh(step = 2) {
  const { nx, ny, h } = GRID, X = nx / step, Y = ny / step, e = H - FACE.lip - FACE.gap, v = [], idx = [];
  for (let j = -1; j <= Y + 1; j++) for (let i = -1; i <= X + 1; i++) {
    const x = i < 0 ? -e : i > X ? e : (i * step - nx / 2) * h, y = j < 0 ? e : j > Y ? -e : (ny / 2 - j * step) * h;
    v.push(x, y);
  }
  const W = X + 3;
  for (let j = 0; j < Y + 2; j++) for (let i = 0; i < W - 1; i++) { const a = j * W + i; idx.push(a, a + W, a + 1, a + 1, a + W, a + W + 1); }
  return { v: new Float32Array(v), idx: new Uint32Array(idx) };
}

// The backdrop: a table top that curves up into a wall, without an edge.
export const COVE = { wall: -620, r: 330, front: 4200, high: 4200, x: 5000 };
export function coveMesh() {
  const { wall, r, front, high, x } = COVE, P = [[0, front, 1, 0], [0, wall + r, 1, 0]], v = [], idx = [];
  for (let k = 1; k < 48; k++) { const a = Math.PI / 2 * k / 48; P.push([r - r * Math.cos(a), wall + r - r * Math.sin(a), Math.cos(a), Math.sin(a)]); }
  P.push([r, wall, 0, 1], [high, wall, 0, 1]);
  let s = -front;
  P.forEach(([y, z, ny, nz], k) => { if (k) s += Math.hypot(y - P[k - 1][0], z - P[k - 1][1]); for (const e of [-1, 1]) v.push(e * x, y, z, 0, ny, nz, s); });
  for (let k = 0; k < P.length - 1; k++) { const a = 2 * k; idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3); }
  return { v: new Float32Array(v), idx: new Uint32Array(idx) };
}

/** Mains lead lying on the table, from behind the clock out to the left. */
export const CABLE_R = 2.4;
export function cablePath() {
  const K = [[-60, -75], [-150, -78], [-250, -62], [-340, -30], [-430, -28], [-540, -70], [-700, -130], [-980, -170], [-1500, -160]], out = [];
  for (let i = 0; i < K.length - 1; i++) for (let s = 0; s < 6; s++) {
    const t = s / 6, [a, b, c, d] = [K[Math.max(i - 1, 0)], K[i], K[i + 1], K[Math.min(i + 2, K.length - 1)]];
    out.push([0, 1].map(k => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t ** 3)));
  }
  return out;
}
export function cableMesh() {
  const P = cablePath(), v = [], idx = [], M = 14;
  P.forEach((p, i) => {
    const a = P[Math.max(i - 1, 0)], b = P[Math.min(i + 1, P.length - 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]), t = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    for (let k = 0; k <= M; k++) { const q = 2 * Math.PI * k / M, c = Math.cos(q), s = Math.sin(q); v.push(p[0] - t[1] * c * CABLE_R, CABLE_R + s * CABLE_R, p[1] + t[0] * c * CABLE_R, -t[1] * c, s, t[0] * c, 0); }
  });
  for (let i = 0; i < P.length - 1; i++) for (let k = 0; k < M; k++) { const a = i * (M + 1) + k; idx.push(a, a + 1, a + M + 1, a + M + 1, a + 1, a + M + 2); }
  return { v: new Float32Array(v), idx: new Uint32Array(idx) };
}
/** Height of the middle of the face plane above the table when the leaning clock stands on its lower back edge. */
export const CENTRE_Y = H * Math.cos(LEAN) + FACE.depth * Math.sin(LEAN);
