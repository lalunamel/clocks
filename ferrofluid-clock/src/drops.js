// Free drops (SPEC.md, "Free drops"; ?drops=old leaves them out). The grid cannot move a small body of fluid: its
// contact line is narrower than a cell, so a drop or sliver of a few mm^3 stays where it is, in whatever shape it has.
// Such a body, once it is off the pool and away from a driven coil, is taken off the grid and carried here as a
// round drop: it pulls itself round, slides under gravity and the gradient of the applied field at the speed of a free
// contact line, merges with other drops, and gives its volume back to the grid when it touches fluid.
import { NX, NY, DX, COLS, ROWS, PITCH, SCALE, NMAG, PARAMS } from './config.js';

export const MAXD = 64;
const HX = NX / 2, HY = NY / 2, TX = NX / 8, TY = NY / 8, UNIT = 1e-8, PW = 96;   // UNIT: m of height per count of the removed sum
const O = {
  wet: 0.12,          // mm: a half-grid cell is part of a body above this
  touch: 0.3,         // mm: a drop that reaches fluid this deep gives itself back to it
  maxVolume: 40 * SCALE * SCALE, minVolume: 0.25,   // mm^3
  interval: 0.1,      // s of fluid time between looks
  follow: 2.5,        // mm: only a body this still between two looks is taken (a moving one is the grid's, and lively)
  // bodies left to the grid: over the face of a driven coil (strokes, dots), or by one whose current has just changed
  // (a slug, a draw, a tap: the fluid taking part in it)
  current: 0.15, over: 0.75, busy: 1.2, busyFor: 0.4,      // over, busy: in magnet pitches
  drag: 15,           // 1/s, on top of the film's own: drho g / (rho drag) is the sliding speed, 60 mm/s
  omega: 30, zeta: 0.55,   // the rounding: a short jiggle that dies out
  morph: 0.25,        // s: from the body as it was drawn to the round drop
  vmax: 62,           // mm/s: about what the grid's own fastest slugs do
  tau: 0.15,          // s: how gently it gathers speed
  give: 0.6,          // s: a drop that touches fluid flows into it over this long
};

// centre (cells), unit major axis ; semi-axes (cells), height (m), volume or height per unit weight ; patch origin (cells),
// share of the way from the patch to the round cap, patch slot ; velocity (m/s, +y down)
const U = `struct D { c: vec4f, s: vec4f, m: vec4f, v: vec4f };
const UNITM = ${UNIT};
// a cap's weight at a cell, averaged over 3 x 3 points of it: a drop of a few cells keeps its outline wherever it sits
fn capW(q: D, cell: vec2f) -> f32 {
  var s = 0.0;
  for (var j = 0; j < 3; j++) { for (var i = 0; i < 3; i++) {
    let e = cell + (vec2f(f32(i), f32(j)) + 0.5)/3.0 - q.c.xy;
    let u = dot(e, q.c.zw)/q.s.x; let v = dot(e, vec2f(-q.c.w, q.c.z))/q.s.y;
    s += max(0.0, 1.0 - u*u - v*v);
  } }
  return s/9.0;
}`;

// max and sum of the mobile height over 2 x 2 cells
const coarseWGSL = `
@group(0) @binding(0) var S: texture_2d<f32>;
@group(0) @binding(1) var<storage,read_write> r: array<vec2f>;
@group(0) @binding(2) var<uniform> hs: vec4f;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) g: vec3u) {
  var m = 0.0; var s = 0.0;
  for (var k = 0u; k < 4u; k++) { let v = max(textureLoad(S, vec2u(g.x*2u + (k & 1u), g.y*2u + (k >> 1u)), 0).x - hs.x, 0.0); m = max(m, v); s += v; }
  r[g.y*${HX}u + g.x] = vec2f(m, s);
}`;

// per drop: the gradient of the applied field's pressure (Pa per m, +y up) and the deepest fluid under it (m)
const probeWGSL = `${U}
@group(0) @binding(0) var S: texture_2d<f32>;
@group(0) @binding(1) var Pc: texture_2d<f32>;
@group(0) @binding(2) var<storage,read> d: array<D>;
@group(0) @binding(3) var<storage,read_write> r: array<vec4f>;
@group(0) @binding(4) var<uniform> hs: vec4f;      // h*, drop count, cell (m)
fn poly(c: vec4f, hm: f32) -> f32 {
  let z = min(hm, 8.0); var r = c.x + z*(c.y + z*(c.z + z*c.w));
  if (hm > 8.0) { r += (hm - 8.0)*min(c.y + 16.0*c.z + 192.0*c.w, 0.0); }
  return r;
}
fn P(q: vec2i, z: f32) -> f32 { return poly(textureLoad(Pc, clamp(q, vec2i(0), vec2i(${NX - 1}, ${NY - 1})), 0), z); }
@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) g: vec3u) {
  if (f32(g.x) >= hs.y) { return; }
  let q = d[g.x]; let c = vec2i(q.c.xy); let z = 500.0*q.s.z; let k = max(2, i32(q.s.x));
  let gx = (P(c + vec2i(k,0), z) - P(c - vec2i(k,0), z))/(2.0*f32(k)*hs.z);
  let gy = (P(c - vec2i(0,k), z) - P(c + vec2i(0,k), z))/(2.0*f32(k)*hs.z);
  var deep = 0.0; let n = i32(ceil(q.s.x)) + 1;
  for (var j = -n; j <= n; j++) { for (var i = -n; i <= n; i++) {
    let p = c + vec2i(i, j); if (p.x < 0 || p.y < 0 || p.x >= ${NX} || p.y >= ${NY}) { continue; }
    let e = vec2f(p) + 0.5 - q.c.xy; let u = dot(e, q.c.zw)/(q.s.x + 0.5); let v = dot(e, vec2f(-q.c.w, q.c.z))/(q.s.y + 0.5);
    if (u*u + v*v < 1.0) { deep = max(deep, textureLoad(S, p, 0).x - hs.x); }
  } }
  r[g.x] = vec4f(gx, gy, deep, 0.0);
}`;

// takes the marked bodies off the grid (summing what each held, and keeping its heights for drawing) and puts what drops
// give back on it
const moveWGSL = `${U}
@group(0) @binding(0) var S: texture_2d<f32>;
@group(0) @binding(1) var o: texture_storage_2d<rgba32float,write>;
@group(0) @binding(2) var<storage,read> mask: array<u32>;
@group(0) @binding(3) var<storage,read_write> took: array<atomic<u32>>;
@group(0) @binding(4) var<storage,read> add: array<D>;     // s.w: height per unit weight (m)
@group(0) @binding(5) var<uniform> hs: vec4f;      // h*, number of drops giving, origin of the region worked on (cells)
@group(0) @binding(6) var<storage,read> into: array<vec4i>;     // per body taken: patch slot, patch origin
@group(0) @binding(7) var<storage,read_write> patch_: array<f32>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) g: vec3u) {
  let p = vec2i(g.xy) + vec2i(hs.zw);
  if (p.x >= ${NX} || p.y >= ${NY}) { return; }
  var c = textureLoad(S, p, 0);
  let id = mask[u32(p.y/2)*${HX}u + u32(p.x/2)];
  if (id != 0u) {
    let h = max(c.x - hs.x, 0.0);
    atomicAdd(&took[id - 1u], u32(round(h/UNITM)));
    let t = into[id - 1u]; let q = p - t.yz;
    if (q.x >= 0 && q.y >= 0 && q.x < ${PW} && q.y < ${PW}) { patch_[u32(t.x*${PW * PW} + q.y*${PW} + q.x)] = h; }
    c = vec4f(min(c.x, hs.x), 0.0, 0.0, 0.0);
  }
  for (var k = 0u; k < u32(hs.y); k++) {
    let q = add[k]; let dh = capW(q, vec2f(p))*q.s.w;
    if (dh > 0.0) {
      // the drop brings some of its momentum (all of it digs a pit where the fluid is shallow)
      let m = max(c.x - hs.x, 0.0); let f = dh/(m + dh);
      c = vec4f(c.x + dh, mix(c.y, 0.3*q.v.x, f), mix(c.z, 0.3*q.v.y, f), 0.0);
    }
  }
  textureStore(o, p, c);
}`;

/** the solver's output shader with the drops laid over the grid's height (what the renderer reads) */
export function stampOutput(code) {
  const was = 'textureStore(o, p, vec4f(max(h - u.hstar, 0.0)*1000.0, t, M));';
  if (!code.includes(was)) throw new Error('shader text changed: ' + was);
  return code.replace('@compute', `${U}
@group(0) @binding(5) var<storage,read> drops: array<D>;
@group(0) @binding(6) var<storage,read> near: array<vec2u>;   // per 8 x 8 tile: which drops reach it
@group(0) @binding(7) var<storage,read> patch_: array<f32>;
// the heights the body had when it was taken, carried along with the drop
fn kept(q: D, cell: vec2f) -> f32 {
  let x = cell - q.m.xy; let i = vec2i(floor(x)); let t = x - floor(x);
  var s = 0.0;
  for (var b = 0; b < 2; b++) { for (var a = 0; a < 2; a++) {
    let n = i + vec2i(a, b); if (n.x < 0 || n.y < 0 || n.x >= ${PW} || n.y >= ${PW}) { continue; }
    s += patch_[u32(i32(q.m.w)*${PW * PW} + n.y*${PW} + n.x)] * select(1.0 - t.x, t.x, a == 1) * select(1.0 - t.y, t.y, b == 1);
  } }
  return s;
}
@compute`).replace(was, `var cap = 0.0; let bits = near[(g.y/8u)*${TX}u + g.x/8u];
  for (var half = 0u; half < 2u; half++) {
    var b = bits[half];
    while (b != 0u) {
      let k = firstTrailingBit(b); b &= b - 1u;
      let q = drops[half*32u + k];
      var z = q.s.z*capW(q, vec2f(g.xy));
      if (q.m.z < 1.0) { z = mix(kept(q, vec2f(g.xy)), z, q.m.z); }
      cap = max(cap, z);
    }
  }
  let g0 = max(h - u.hstar, 0.0); var drawn = g0;
  if (cap > 0.0) { let big = max(g0, cap); let r = min(g0, cap)/big; drawn = big*pow(1.0 + r*r*r, 1.0/3.0); }
  textureStore(o, p, vec4f(drawn*1000.0, t, M));`);
}

export async function createDrops(device, { S, Pc }) {
  const currents = new Float32Array(NMAG), ref = new Float32Array(NMAG), changed = new Float32Array(NMAG).fill(-9);
  const B = GPUBufferUsage;
  const buf = (size, usage) => device.createBuffer({ size, usage });
  const pipe = async code => device.createComputePipelineAsync({ layout: 'auto', compute: { module: device.createShaderModule({ code }), entryPoint: 'main' } });
  const [coarseP, probeP, moveP] = await Promise.all([coarseWGSL, probeWGSL, moveWGSL].map(pipe));
  const bind = (p, res) => device.createBindGroup({ layout: p.getBindGroupLayout(0),
    entries: res.map((r, i) => ({ binding: i, resource: r instanceof GPUBuffer ? { buffer: r } : r.createView() })) });
  const U4 = () => buf(16, B.UNIFORM | B.COPY_DST);
  const coarseB = buf(HX * HY * 8, B.STORAGE | B.COPY_SRC), coarseU = U4();
  const dropB = buf(MAXD * 64, B.STORAGE | B.COPY_DST), nearB = buf(TX * TY * 8, B.STORAGE | B.COPY_DST);
  const probeB = buf(MAXD * 16, B.STORAGE | B.COPY_SRC), probeU = U4();
  const maskB = buf(HX * HY * 4, B.STORAGE | B.COPY_DST), tookB = buf(MAXD * 4, B.STORAGE | B.COPY_SRC | B.COPY_DST);
  const addB = buf(MAXD * 64, B.STORAGE | B.COPY_DST), moveU = U4();
  const intoB = buf(MAXD * 16, B.STORAGE | B.COPY_DST), patchB = buf(MAXD * PW * PW * 4, B.STORAGE | B.COPY_DST);
  const reads = [];
  const read = (size) => { let r = reads.find(x => !x.busy && x.size === size); if (!r) reads.push(r = { busy: false, size, b: buf(size, B.COPY_DST | B.MAP_READ) }); r.busy = true; return r; };
  const mapped = async (r, T) => { await r.b.mapAsync(GPUMapMode.READ); const d = new T(r.b.getMappedRange().slice(0)); r.b.unmap(); r.busy = false; return d; };

  const drops = [];          // {x, y (mm, y up), vx, vy, v (mm^3), q1, q2, w1, w2 (shape and its rate), born}
  let taking = [], seen = [], since = 0, looking = false, probing = false, epoch = 0, time = 0;
  const stats = { taken: 0, returned: 0, merged: 0, looks: 0, lookMs: 0 };

  const radius = v => Math.cbrt(Math.max(v, 1e-3));       // mm: a paraboloid cap of height 0.64 a has volume a^3
  // semi-axes (mm), axis and height (mm) of a drop as drawn
  function shape(d) {
    // (from the width the body was drawn with to the round drop's, the height following so that the volume is kept)
    const t = morph(d), a = d.a0 ? d.a0 * (1 - t) + radius(d.v) * t : radius(d.v);
    const m = Math.min(Math.hypot(d.q1, d.q2), 0.9), th = 0.5 * Math.atan2(d.q2, d.q1);
    return { a: a * Math.exp(m), b: a * Math.exp(-m), c: Math.cos(th), s: Math.sin(th), H: 2 * d.v / (Math.PI * a * a) };
  }
  const cx = x => x / DX + NX / 2, cy = y => NY / 2 - y / DX;
  const morph = d => { const t = Math.min(1, (time - d.born) / O.morph); return t * t * (3 - 2 * t); };
  const pack = (arr, k, d, extra) => {
    const g = shape(d), m = morph(d);
    arr.set([cx(d.x), cy(d.y), g.c, -g.s, g.a / DX, g.b / DX, g.H * 1e-3, extra ?? d.v,
      d.ox + cx(d.x) - cx(d.x0), d.oy + cy(d.y) - cy(d.y0), Math.min(1, m / 0.3), d.slot, d.vx * 1e-3, -d.vy * 1e-3, 0, 0], 16 * k);
  };
  // weights of a drop's cap on the cells, as the shaders have them
  function eachCell(d, f) {
    const g = shape(d), a = g.a / DX, b = g.b / DX, x0 = cx(d.x), y0 = cy(d.y);
    for (let j = Math.max(0, Math.floor(y0 - a - 1)); j < Math.min(NY, y0 + a + 1); j++) for (let i = Math.max(0, Math.floor(x0 - a - 1)); i < Math.min(NX, x0 + a + 1); i++) {
      let w = 0;
      for (let q = 0; q < 3; q++) for (let p = 0; p < 3; p++) {
        const ex = i + (p + 0.5) / 3 - x0, ey = j + (q + 0.5) / 3 - y0, u = (ex * g.c - ey * g.s) / a, v = (ex * g.s + ey * g.c) / b;
        w += Math.max(0, 1 - u * u - v * v);
      }
      if (w > 0) f(j * NX + i, w / 9, g);
    }
  }

  function driven(x, y) {
    const c0 = Math.round(x / PITCH + (COLS - 1) / 2), r0 = Math.round((ROWS - 1) / 2 - y / PITCH);
    for (let r = Math.max(0, r0 - 1); r <= Math.min(ROWS - 1, r0 + 1); r++) for (let c = Math.max(0, c0 - 1); c <= Math.min(COLS - 1, c0 + 1); c++) {
      const i = r * COLS + c, dist = Math.hypot(x - (c - (COLS - 1) / 2) * PITCH, y - ((ROWS - 1) / 2 - r) * PITCH) / PITCH;
      if (dist < O.over && currents[i] > O.current) return true;
      if (dist < O.busy && time - changed[i] < O.busyFor) return true;
    }
    return false;
  }

  // label the bodies on the half grid; the small, undriven ones off the pool are to be taken
  function look(data) {
    const N = HX * HY, label = new Uint8Array(N), found = [], stack = [], cell = (2 * DX) ** 2 / 4;
    const wet = k => data[2 * k] * 1000 > O.wet;
    for (let k0 = 0; k0 < N; k0++) {
      if (label[k0] || !wet(k0)) continue;
      const cells = []; let seenCells = 0, peak = 0, vol = 0, x = 0, y = 0, xx = 0, yy = 0, xy = 0, pool = false, i0 = HX, i1 = 0, j0 = HY, j1 = 0;
      label[k0] = 1; stack.push(k0);
      while (stack.length) {
        const k = stack.pop(), i = k % HX, j = (k / HX) | 0;
        if (j >= HY - 2) pool = true;
        i0 = Math.min(i0, i); i1 = Math.max(i1, i); j0 = Math.min(j0, j); j1 = Math.max(j1, j);
        if (cells.length < 700) cells.push(k);
        else pool = true;            // (far too big to be a drop: only its size matters)
        const top = data[2 * k] * 1000; if (top > peak) peak = top; if (top > 0.3) seenCells++;
        const m = data[2 * k + 1] * 1000 * DX * DX, X = (2 * i + 1 - NX / 2) * DX, Y = (NY / 2 - 2 * j - 1) * DX;
        vol += m; x += m * X; y += m * Y; xx += m * (X * X + cell / 3); yy += m * (Y * Y + cell / 3); xy += m * X * Y;
        for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
          const n = k + b * HX + a;
          if (i + a >= 0 && i + a < HX && n >= 0 && n < N && !label[n] && wet(n)) { label[n] = 1; stack.push(n); }
        }
      }
      // (and its heights must fit a patch, a cell round included)
      if (pool || peak < 0.45 || vol < O.minVolume || vol > O.maxVolume || 2 * (i1 - i0 + 3) > PW || 2 * (j1 - j0 + 3) > PW) continue;
      x /= vol; y /= vol;
      if (driven(x, y)) continue;
      const sxx = xx / vol - x * x, syy = yy / vol - y * y, sxy = xy / vol - x * y;
      const half = Math.hypot((sxx - syy) / 2, sxy), mid = (sxx + syy) / 2;
      const q = Math.min(0.8, 0.25 * Math.log((mid + half) / Math.max(mid - half, cell / 3))), th2 = Math.atan2(2 * sxy, sxx - syy);
      found.push({ x, y, v: vol, a0: Math.min(2 * radius(vol), Math.max(0.6 * radius(vol), 1.1 * Math.sqrt(seenCells * (2 * DX) ** 2 / Math.PI))), q1: q * Math.cos(th2), q2: q * Math.sin(th2), cells, ox: i0 + i1 + 1 - PW / 2, oy: j0 + j1 + 1 - PW / 2,
        ext: Math.max(i1 - i0, j1 - j0) + 4 });
    }
    // (seen twice in the same place: what moves is not stuck, and what a slug or a neck sheds it often takes straight back)
    const again = found.filter(f => {
      const p = seen.find(p => Math.hypot(p.x - f.x, p.y - f.y) < O.follow && Math.abs(p.v - f.v) < 0.25 * f.v + 0.2);
      if (p) { f.vx = (f.x - p.x) / O.interval; f.vy = (f.y - p.y) / O.interval; }        // (the drop starts with the body's own)
      return p;
    });
    seen = found;
    return again;
  }

  function merge() {
    for (let i = 0; i < drops.length; i++) for (let j = drops.length - 1; j > i; j--) {
      const p = drops[i], q = drops[j], dx = q.x - p.x, dy = q.y - p.y, dist = Math.hypot(dx, dy);
      if (p.pending || q.pending || p.giving || q.giving || morph(p) < 1 || morph(q) < 1 || dist > 0.9 * (radius(p.v) + radius(q.v))) continue;
      const v = p.v + q.v, a = p.v / v, b = q.v / v;
      // the two come together as one stretched along the line between them, and pull round
      const m = Math.min(0.6, 0.45 * dist / radius(v)), th2 = 2 * Math.atan2(dy, dx);
      Object.assign(p, { x: p.x * a + q.x * b, y: p.y * a + q.y * b, vx: p.vx * a + q.vx * b, vy: p.vy * a + q.vy * b, v,
        q1: p.q1 * a + q.q1 * b + m * Math.cos(th2), q2: p.q2 * a + q.q2 * b + m * Math.sin(th2) });
      drops.splice(j, 1); stats.merged++;
    }
  }

  function advance(dt) {
    const rho = PARAMS.rho + PARAMS.addedMass * PARAMS.rhoCarrier, g = (PARAMS.rho - PARAMS.rhoCarrier) * PARAMS.g / rho;
    for (const d of drops) {
      const r = radius(d.v), H = 0.64 * r * 1e-3, k = O.drag + Math.min(3 * PARAMS.filmNu / (H * H), 4000);
      // field: force per volume = grad P (Pa/m) -> mm/s^2. It heads for the speed at which drag holds that force,
      // gathering it gently, and from rest while it is still pulling round
      let ux = (d.gx ?? 0) / rho * 1000 / k, uy = ((d.gy ?? 0) / rho - g) * 1000 / k;
      const top = Math.hypot(ux, uy); if (top > O.vmax) { ux *= O.vmax / top; uy *= O.vmax / top; }
      const m0 = morph(d), f = 1 - Math.exp(-dt * m0 / O.tau), slow = d.giving ? Math.exp(-dt / 0.08) : 1;
      d.vx = (d.vx + (ux - d.vx) * (d.giving ? 0 : f)) * slow; d.vy = (d.vy + (uy - d.vy) * (d.giving ? 0 : f)) * slow;
      d.x += d.vx * dt; d.y += d.vy * dt;
      const X = (NX / 2) * DX - r, Y = (NY / 2) * DX - r;
      if (Math.abs(d.x) > X) { d.x = Math.sign(d.x) * X; d.vx = 0; }
      if (Math.abs(d.y) > Y) { d.y = Math.sign(d.y) * Y; d.vy = 0; }
      // shape: a damped spring towards round, a little drawn out along the way it is going
      const m = 0.12 * Math.min(1, Math.hypot(d.vx, d.vy) / 60), th2 = 2 * Math.atan2(d.vy, d.vx);
      if (morph(d) < 1) { d.q1 = d.q01 * (1 - morph(d)); d.q2 = d.q02 * (1 - morph(d)); }
      else for (const [q, w, t] of [['q1', 'w1', m * Math.cos(th2)], ['q2', 'w2', m * Math.sin(th2)]]) {
        d[w] += dt * (O.omega * O.omega * (t - d[q]) - 2 * O.zeta * O.omega * d[w]);
        d[q] += dt * d[w];
      }
    }
    merge();
  }

  // the move pass: take the bodies in `take` off the grid, and put each {drop, v} of `give` on it in the drop's shape.
  // Only the region they cover is worked on and copied back.
  function move(cur, take, give) {
    let x0 = NX, y0 = NY, x1 = 0, y1 = 0;
    const cover = (a, b, c, d) => { x0 = Math.min(x0, a); y0 = Math.min(y0, b); x1 = Math.max(x1, c); y1 = Math.max(y1, d); };
    const mask = new Uint32Array(HX * HY), into = new Int32Array(MAXD * 4);
    take.forEach((f, n) => { for (const k of f.cells) mask[k] = n + 1; });
    take.forEach((f, n) => {       // one cell round each, for its thin edge
      for (const k of f.cells) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
        const i = k % HX + a, m = k + b * HX + a;
        if (i >= 0 && i < HX && m >= 0 && m < HX * HY) {
          if (!mask[m]) mask[m] = n + 1;
          const x = 2 * i, y = 2 * ((m / HX) | 0); cover(x, y, x + 2, y + 2);
        }
      }
      into.set([f.drop.slot, f.ox, f.oy, 0], 4 * n);
    });
    const add = new Float32Array(MAXD * 16);
    give.forEach(({ d, v }, n) => {
      let sum = 0; eachCell(d, (k, w) => { sum += w; });
      pack(add, n, d, v / (sum * DX * DX) * 1e-3);
      const a = shape(d).a / DX + 2;
      cover(Math.floor(cx(d.x) - a), Math.floor(cy(d.y) - a), Math.ceil(cx(d.x) + a), Math.ceil(cy(d.y) + a));
    });
    x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(NX, x1); y1 = Math.min(NY, y1);
    if (x1 <= x0 || y1 <= y0) return;
    device.queue.writeBuffer(maskB, 0, mask);
    device.queue.writeBuffer(intoB, 0, into);
    device.queue.writeBuffer(addB, 0, add);
    device.queue.writeBuffer(tookB, 0, new Uint32Array(MAXD));
    device.queue.writeBuffer(moveU, 0, new Float32Array([PARAMS.hFilm, give.length, x0, y0]));
    const enc = device.createCommandEncoder();
    for (const f of take) enc.clearBuffer(patchB, f.drop.slot * PW * PW * 4, PW * PW * 4);
    const pass = enc.beginComputePass();
    pass.setPipeline(moveP); pass.setBindGroup(0, bind(moveP, [S[cur], S[1 - cur], maskB, tookB, addB, moveU, intoB, patchB]));
    pass.dispatchWorkgroups(Math.ceil((x1 - x0) / 8), Math.ceil((y1 - y0) / 8)); pass.end();
    enc.copyTextureToTexture({ texture: S[1 - cur], origin: [x0, y0] }, { texture: S[cur], origin: [x0, y0] }, [x1 - x0, y1 - y0]);
    let r = null;
    if (take.length) { r = read(MAXD * 4); enc.copyBufferToBuffer(tookB, 0, r.b, 0, MAXD * 4); }
    device.queue.submit([enc.finish()]);
    if (r) {
      const at = epoch;
      mapped(r, Uint32Array).then(n => {
        if (at !== epoch) return;
        take.forEach((f, k) => {
          f.drop.v = n[k] * UNIT * DX * DX * 1e3; f.drop.pending = false;
          // what had all but gone by the time it was taken is put straight back: a speck would appear from nowhere
          if (f.drop.v < O.minVolume) f.drop.back = true;
        });
      });
    }
  }

  function upload() {
    const data = new Float32Array(MAXD * 16), near = new Uint32Array(TX * TY * 2);
    drops.forEach((d, n) => {
      pack(data, n, d);
      const a = Math.max(data[16 * n + 4] + 1, morph(d) < 1 ? d.ext : 0), x = data[16 * n], y = data[16 * n + 1];
      for (let j = Math.max(0, (y - a) >> 3); j <= Math.min(TY - 1, (y + a) >> 3); j++)
        for (let i = Math.max(0, (x - a) >> 3); i <= Math.min(TX - 1, (x + a) >> 3); i++) near[(j * TX + i) * 2 + (n >> 5)] |= 1 << (n & 31);
    });
    device.queue.writeBuffer(dropB, 0, data);
    device.queue.writeBuffer(nearB, 0, near);
  }

  let uploaded = 0;
  return {
    buffers: { dropB, nearB, patchB }, list: drops, stats, options: O, morph,
    /** the bodies of the last look that could be taken (tools: to film what is about to happen) */
    get candidates() { return seen; },
    get count() { return drops.length; },
    setCurrents(c) { for (let i = 0; i < NMAG; i++) { currents[i] = c[i]; if (Math.abs(c[i] - ref[i]) > 0.15) { ref[i] = c[i]; changed[i] = time; } } },
    clear() { drops.length = 0; taking = []; seen = []; since = 0; epoch++; upload(); },
    /** before a frame's substeps: the state is S[cur] as the frames already submitted leave it; dt: fluid time of this one */
    update(cur, dt) {
      time += dt;
      const give = [];
      if (dt > 0) {
        advance(dt);
        // one that touches fluid flows into it over a short while
        for (let n = drops.length - 1; n >= 0; n--) {
          const d = drops[n];
          if (d.back) { give.push({ d: { ...d }, v: d.v }); drops.splice(n, 1); stats.returned++; continue; }
          if (!d.giving && d.touch && !d.pending && morph(d) >= 1) { d.giving = O.give; }
          if (!d.giving) continue;
          const share = d.giving <= dt * 1.5 ? 1 : dt / d.giving;
          d.giving -= dt;
          give.push({ d: { ...d }, v: d.v * share });
          d.v -= d.v * share;
          if (share === 1) { drops.splice(n, 1); stats.returned++; }
        }
      }
      const take = [];
      for (const f of taking) {
        if (drops.length >= MAXD) break;
        let slot = 0; while (drops.some(d => d.slot === slot)) slot++;
        f.drop = { x: f.x, y: f.y, x0: f.x, y0: f.y, ox: f.ox, oy: f.oy, ext: f.ext, slot, vx: f.vx ?? 0, vy: f.vy ?? 0, v: f.v,
          a0: f.a0, q1: f.q1, q2: f.q2, q01: f.q1, q02: f.q2, w1: 0, w2: 0, born: time, pending: true, giving: 0 };
        drops.push(f.drop); take.push(f); stats.taken++;
      }
      taking = [];
      if (take.length || give.length) { move(cur, take, give); if (take.length) seen = []; }
      if (drops.length || uploaded) upload();
      uploaded = drops.length;
      // look for bodies
      since += dt;
      if (since >= O.interval && !looking && !take.length) {
        since = 0; looking = true;
        device.queue.writeBuffer(coarseU, 0, new Float32Array([PARAMS.hFilm, 0, 0, 0]));
        const enc = device.createCommandEncoder(), pass = enc.beginComputePass(), r = read(HX * HY * 8), at = epoch;
        pass.setPipeline(coarseP); pass.setBindGroup(0, bind(coarseP, [S[cur], coarseB, coarseU])); pass.dispatchWorkgroups(HX / 8, HY / 8); pass.end();
        enc.copyBufferToBuffer(coarseB, 0, r.b, 0, HX * HY * 8);
        device.queue.submit([enc.finish()]);
        mapped(r, Float32Array).then(d => { looking = false; if (at !== epoch) return; const t = performance.now(); taking = look(d); stats.looks++; stats.lookMs += performance.now() - t; });
      }
      // what is under each drop, and which way the field pulls it
      if (drops.length && !probing) {
        probing = true;
        const asked = drops.slice(), at = epoch;
        device.queue.writeBuffer(probeU, 0, new Float32Array([PARAMS.hFilm, asked.length, DX * 1e-3, 0]));
        const enc = device.createCommandEncoder(), pass = enc.beginComputePass(), r = read(MAXD * 16);
        pass.setPipeline(probeP); pass.setBindGroup(0, bind(probeP, [S[cur], Pc, dropB, probeB, probeU])); pass.dispatchWorkgroups(asked.length); pass.end();
        enc.copyBufferToBuffer(probeB, 0, r.b, 0, MAXD * 16);
        device.queue.submit([enc.finish()]);
        mapped(r, Float32Array).then(d => {
          probing = false;
          if (at !== epoch) return;
          asked.forEach((q, k) => { q.gx = d[4 * k]; q.gy = d[4 * k + 1]; q.touch = d[4 * k + 2] * 1000 > O.touch; });
        });
      }
    },
    /** gives every drop back to the grid at once (the harness, before it saves the GPU's state) */
    flush(cur) { if (drops.length) { move(cur, [], drops.splice(0).map(d => ({ d, v: d.v }))); upload(); uploaded = 0; } taking = []; seen = []; },
    // the drops in the solver's sums: per magnet cell (mm^3), total, and on a height map (mm, row 0 at the top)
    addVolumes(v, list = drops) {
      for (const d of list) {
        const c = Math.min(COLS - 1, Math.max(0, Math.round(d.x / PITCH + (COLS - 1) / 2))), r = Math.min(ROWS - 1, Math.max(0, Math.round((ROWS - 1) / 2 - d.y / PITCH)));
        if (r * COLS + c < NMAG) v[r * COLS + c] += d.v;
      }
      return v;
    },
    snapshot: () => drops.map(d => ({ ...d })),
    volume: (list = drops) => list.reduce((s, d) => s + d.v, 0),
    addHeight(h) {
      for (const d of drops) eachCell(d, (k, w, g) => { h[k] += g.H * w; });
      return h;
    },
  };
}
