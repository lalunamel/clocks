// Free drops (SPEC.md, "Free drops"; ?drops=old leaves them out). The grid cannot move a small body of fluid: its
// contact line is narrower than a cell, so a drop or sliver of a few mm^3 stays where it is, in whatever shape it has.
// Such a body, once it is off the pool and away from a driven coil, is taken off the grid and carried here as a
// round drop: it pulls itself round, slides under gravity and the gradient of the applied field at the speed of a free
// contact line, merges with other drops, and gives its volume back to the grid when it touches fluid.
import { NX, NY, DX, COLS, ROWS, PITCH, SCALE, NMAG, PARAMS } from './config.js';

export const MAXD = 64;
const HX = NX / 2, HY = NY / 2, TX = NX / 8, TY = NY / 8, UNIT = 1e-8;   // UNIT: m of height per count of the removed sum
const O = {
  wet: 0.12,          // mm: a half-grid cell is part of a body above this
  touch: 0.3,         // mm: a drop that reaches fluid this deep gives itself back to it
  maxVolume: 40 * SCALE * SCALE, minVolume: 0.25,   // mm^3
  interval: 0.1,      // s of fluid time between looks
  follow: 10,         // mm: a body seen again within this of where it was at the last look is the same one
  // bodies left to the grid: over the face of a driven coil (strokes, dots), or by one whose current has just changed
  // (a slug, a draw, a tap: the fluid taking part in it)
  current: 0.15, over: 0.75, busy: 1.2, busyFor: 0.4,      // over, busy: in magnet pitches
  drag: 15,           // 1/s, on top of the film's own: drho g / (rho drag) is the sliding speed, 60 mm/s
  omega: 30, zeta: 0.55,   // the rounding: a short jiggle that dies out
  vmax: 220,          // mm/s
};

const U = `struct D { c: vec4f, s: vec4f };   // centre (cells), unit major axis ; semi-axes (cells), height (m), volume
const UNITM = ${UNIT};`;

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

// takes the marked bodies off the grid (summing what each held) and puts given-back drops on it
const moveWGSL = `${U}
@group(0) @binding(0) var S: texture_2d<f32>;
@group(0) @binding(1) var o: texture_storage_2d<rgba32float,write>;
@group(0) @binding(2) var<storage,read> mask: array<u32>;
@group(0) @binding(3) var<storage,read_write> took: array<atomic<u32>>;
@group(0) @binding(4) var<storage,read> add: array<D>;     // s.w: height per unit weight (m)
@group(0) @binding(5) var<uniform> hs: vec4f;      // h*, number of drops given back
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) g: vec3u) {
  var c = textureLoad(S, vec2u(g.xy), 0);
  let id = mask[(g.y/2u)*${HX}u + g.x/2u];
  if (id != 0u) {
    let m = u32(round(max(c.x - hs.x, 0.0)/UNITM));
    atomicAdd(&took[id - 1u], m);
    c = vec4f(c.x - f32(m)*UNITM, 0.0, 0.0, 0.0);
  }
  for (var k = 0u; k < u32(hs.y); k++) {
    let q = add[k]; let e = vec2f(g.xy) + 0.5 - q.c.xy;
    let u = dot(e, q.c.zw)/q.s.x; let v = dot(e, vec2f(-q.c.w, q.c.z))/q.s.y;
    let w = 1.0 - u*u - v*v; if (w > 0.0) { c.x += w*q.s.w; }
  }
  textureStore(o, vec2u(g.xy), c);
}`;

/** the solver's output shader with the drops laid over the grid's height (what the renderer reads) */
export function stampOutput(code) {
  const was = 'textureStore(o, p, vec4f(max(h - u.hstar, 0.0)*1000.0, t, M));';
  if (!code.includes(was)) throw new Error('shader text changed: ' + was);
  return code.replace('@compute', `${U}
@group(0) @binding(5) var<storage,read> drops: array<D>;
@group(0) @binding(6) var<storage,read> near: array<vec2u>;   // per 8 x 8 tile: which drops reach it
@compute`).replace(was, `var cap = 0.0; let bits = near[(g.y/8u)*${TX}u + g.x/8u];
  for (var half = 0u; half < 2u; half++) {
    var b = bits[half];
    while (b != 0u) {
      let k = firstTrailingBit(b); b &= b - 1u;
      let q = drops[half*32u + k]; let e = vec2f(g.xy) + 0.5 - q.c.xy;
      let a0 = dot(e, q.c.zw)/q.s.x; let a1 = dot(e, vec2f(-q.c.w, q.c.z))/q.s.y;
      cap = max(cap, q.s.z*(1.0 - a0*a0 - a1*a1));
    }
  }
  textureStore(o, p, vec4f(max(max(h - u.hstar, 0.0), cap)*1000.0, t, M));`);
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
  const dropB = buf(MAXD * 32, B.STORAGE | B.COPY_DST), nearB = buf(TX * TY * 8, B.STORAGE | B.COPY_DST);
  const probeB = buf(MAXD * 16, B.STORAGE | B.COPY_SRC), probeU = U4();
  const maskB = buf(HX * HY * 4, B.STORAGE | B.COPY_DST), tookB = buf(MAXD * 4, B.STORAGE | B.COPY_SRC | B.COPY_DST);
  const addB = buf(MAXD * 32, B.STORAGE | B.COPY_DST), moveU = U4();
  const reads = [];
  const read = (size) => { let r = reads.find(x => !x.busy && x.size === size); if (!r) reads.push(r = { busy: false, size, b: buf(size, B.COPY_DST | B.MAP_READ) }); r.busy = true; return r; };
  const mapped = async (r, T) => { await r.b.mapAsync(GPUMapMode.READ); const d = new T(r.b.getMappedRange().slice(0)); r.b.unmap(); r.busy = false; return d; };

  const drops = [];          // {x, y (mm, y up), vx, vy, v (mm^3), q1, q2, w1, w2 (shape and its rate), born}
  let taking = [], seen = [], since = 0, looking = false, probing = false, epoch = 0, time = 0;
  const stats = { taken: 0, returned: 0, merged: 0, looks: 0, lookMs: 0 };

  const radius = v => Math.cbrt(Math.max(v, 1e-3));       // mm: a paraboloid cap of height 0.64 a has volume a^3
  // semi-axes (mm), axis and height (mm) of a drop as drawn
  function shape(d) {
    const a = radius(d.v), m = Math.min(Math.hypot(d.q1, d.q2), 0.9), th = 0.5 * Math.atan2(d.q2, d.q1);
    return { a: a * Math.exp(m), b: a * Math.exp(-m), c: Math.cos(th), s: Math.sin(th), H: 2 * d.v / (Math.PI * a * a) };
  }
  const cx = x => x / DX + NX / 2, cy = y => NY / 2 - y / DX;
  const pack = (arr, k, d, extra) => { const g = shape(d); arr.set([cx(d.x), cy(d.y), g.c, -g.s, g.a / DX, g.b / DX, g.H * 1e-3, extra ?? d.v], 8 * k); };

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
      const cells = []; let vol = 0, x = 0, y = 0, xx = 0, yy = 0, xy = 0, pool = false;
      label[k0] = 1; stack.push(k0);
      while (stack.length) {
        const k = stack.pop(), i = k % HX, j = (k / HX) | 0;
        if (j >= HY - 2) pool = true;
        if (cells.length < 700) cells.push(k);
        else pool = true;            // (far too big to be a drop: only its size matters)
        const m = data[2 * k + 1] * 1000 * DX * DX, X = (2 * i + 1 - NX / 2) * DX, Y = (NY / 2 - 2 * j - 1) * DX;
        vol += m; x += m * X; y += m * Y; xx += m * (X * X + cell / 3); yy += m * (Y * Y + cell / 3); xy += m * X * Y;
        for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
          const n = k + b * HX + a;
          if (i + a >= 0 && i + a < HX && n >= 0 && n < N && !label[n] && wet(n)) { label[n] = 1; stack.push(n); }
        }
      }
      if (pool || vol < O.minVolume || vol > O.maxVolume) continue;
      x /= vol; y /= vol;
      if (driven(x, y)) continue;
      const sxx = xx / vol - x * x, syy = yy / vol - y * y, sxy = xy / vol - x * y;
      const half = Math.hypot((sxx - syy) / 2, sxy), mid = (sxx + syy) / 2;
      const q = Math.min(0.8, 0.25 * Math.log((mid + half) / Math.max(mid - half, cell / 3))), th2 = Math.atan2(2 * sxy, sxx - syy);
      found.push({ x, y, v: vol, q1: q * Math.cos(th2), q2: q * Math.sin(th2), cells });
    }
    // (seen twice: what a slug or a neck sheds and takes straight back is left alone)
    const again = found.filter(f => {
      const p = seen.find(p => Math.hypot(p.x - f.x, p.y - f.y) < O.follow && Math.abs(p.v - f.v) < 0.4 * f.v + 0.5);
      if (p) { f.vx = (f.x - p.x) / O.interval; f.vy = (f.y - p.y) / O.interval; }
      return p;
    });
    seen = found;
    return again;
  }

  function merge() {
    for (let i = 0; i < drops.length; i++) for (let j = drops.length - 1; j > i; j--) {
      const p = drops[i], q = drops[j], dx = q.x - p.x, dy = q.y - p.y, dist = Math.hypot(dx, dy);
      if (p.pending || q.pending || dist > 0.9 * (radius(p.v) + radius(q.v))) continue;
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
      // field: force per volume = grad P (Pa/m) -> mm/s^2
      const ax = (d.gx ?? 0) / rho * 1000, ay = ((d.gy ?? 0) / rho - g) * 1000;
      d.vx = (d.vx + dt * ax) / (1 + dt * k); d.vy = (d.vy + dt * ay) / (1 + dt * k);
      const sp = Math.hypot(d.vx, d.vy); if (sp > O.vmax) { d.vx *= O.vmax / sp; d.vy *= O.vmax / sp; }
      d.x += d.vx * dt; d.y += d.vy * dt;
      const X = (NX / 2) * DX - r, Y = (NY / 2) * DX - r;
      if (Math.abs(d.x) > X) { d.x = Math.sign(d.x) * X; d.vx = 0; }
      if (Math.abs(d.y) > Y) { d.y = Math.sign(d.y) * Y; d.vy = 0; }
      // shape: a damped spring towards round, a little drawn out along the way it is going
      const m = 0.12 * Math.min(1, Math.hypot(d.vx, d.vy) / 60), th2 = 2 * Math.atan2(d.vy, d.vx);
      for (const [q, w, t] of [['q1', 'w1', m * Math.cos(th2)], ['q2', 'w2', m * Math.sin(th2)]]) {
        d[w] += dt * (O.omega * O.omega * (t - d[q]) - 2 * O.zeta * O.omega * d[w]);
        d[q] += dt * d[w];
      }
    }
    merge();
  }

  // the move pass: take the bodies in `take` off the grid, give the drops in `give` back to it
  function move(cur, take, give) {
    const mask = new Uint32Array(HX * HY);
    take.forEach((f, n) => {
      const id = n + 1;
      for (const k of f.cells) mask[k] = id;
    });
    take.forEach((f, n) => {       // one cell round each, for its thin edge
      for (const k of f.cells) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
        const i = k % HX + a, m = k + b * HX + a;
        if (i >= 0 && i < HX && m >= 0 && m < HX * HY && !mask[m]) mask[m] = n + 1;
      }
    });
    const add = new Float32Array(MAXD * 8);
    give.forEach((d, n) => {
      const g = shape(d), a = g.a / DX, b = g.b / DX, x0 = cx(d.x), y0 = cy(d.y);
      let sum = 0;
      for (let j = Math.max(0, Math.floor(y0 - a - 1)); j < Math.min(NY, y0 + a + 1); j++) for (let i = Math.max(0, Math.floor(x0 - a - 1)); i < Math.min(NX, x0 + a + 1); i++) {
        const ex = i + 0.5 - x0, ey = j + 0.5 - y0, u = (ex * g.c - ey * g.s) / a, v = (ex * g.s + ey * g.c) / b;
        sum += Math.max(0, 1 - u * u - v * v);
      }
      pack(add, n, d, d.v / (sum * DX * DX) * 1e-3);
    });
    device.queue.writeBuffer(maskB, 0, mask);
    device.queue.writeBuffer(addB, 0, add);
    device.queue.writeBuffer(tookB, 0, new Uint32Array(MAXD));
    device.queue.writeBuffer(moveU, 0, new Float32Array([PARAMS.hFilm, give.length, 0, 0]));
    const enc = device.createCommandEncoder(), pass = enc.beginComputePass();
    pass.setPipeline(moveP); pass.setBindGroup(0, bind(moveP, [S[cur], S[1 - cur], maskB, tookB, addB, moveU]));
    pass.dispatchWorkgroups(NX / 8, NY / 8); pass.end();
    enc.copyTextureToTexture({ texture: S[1 - cur] }, { texture: S[cur] }, [NX, NY]);
    let r = null;
    if (take.length) { r = read(MAXD * 4); enc.copyBufferToBuffer(tookB, 0, r.b, 0, MAXD * 4); }
    device.queue.submit([enc.finish()]);
    if (r) {
      const at = epoch;
      mapped(r, Uint32Array).then(n => {
        if (at !== epoch) return;
        take.forEach((f, k) => { f.drop.v = n[k] * UNIT * DX * DX * 1e3; f.drop.pending = false; });
      });
    }
  }

  function upload() {
    const data = new Float32Array(MAXD * 8), near = new Uint32Array(TX * TY * 2);
    drops.forEach((d, n) => {
      pack(data, n, d);
      const a = data[8 * n + 4] + 1, x = data[8 * n], y = data[8 * n + 1];
      for (let j = Math.max(0, (y - a) >> 3); j <= Math.min(TY - 1, (y + a) >> 3); j++)
        for (let i = Math.max(0, (x - a) >> 3); i <= Math.min(TX - 1, (x + a) >> 3); i++) near[(j * TX + i) * 2 + (n >> 5)] |= 1 << (n & 31);
    });
    device.queue.writeBuffer(dropB, 0, data);
    device.queue.writeBuffer(nearB, 0, near);
  }

  let uploaded = 0;
  return {
    buffers: { dropB, nearB }, list: drops, stats, options: O,
    get count() { return drops.length; },
    setCurrents(c) { for (let i = 0; i < NMAG; i++) { currents[i] = c[i]; if (Math.abs(c[i] - ref[i]) > 0.15) { ref[i] = c[i]; changed[i] = time; } } },
    clear() { drops.length = 0; taking = []; seen = []; since = 0; epoch++; upload(); },
    /** before a frame's substeps: the state is S[cur] as the frames already submitted leave it; dt: fluid time of this one */
    update(cur, dt) {
      time += dt;
      const give = [];
      if (dt > 0) {
        advance(dt);
        for (let n = drops.length - 1; n >= 0; n--) if (drops[n].touch && !drops[n].pending) { give.push(drops[n]); drops.splice(n, 1); stats.returned++; }
      }
      const take = [];
      for (const f of taking) {
        if (drops.length >= MAXD) break;
        f.drop = { x: f.x, y: f.y, vx: f.vx, vy: f.vy, v: f.v, q1: f.q1, q2: f.q2, w1: 0, w2: 0, born: time, pending: true };
        drops.push(f.drop); take.push(f); stats.taken++;
      }
      taking = [];
      if (take.length || give.length) { move(cur, take, give); seen = []; }
      if (drops.length || uploaded) upload();
      uploaded = drops.length;
      // look for bodies
      since += dt;
      if (since >= O.interval && !looking && !take.length && !give.length) {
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
    flush(cur) { if (drops.length) { move(cur, [], drops.splice(0)); upload(); uploaded = 0; } taking = []; seen = []; },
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
      for (const d of drops) {
        const g = shape(d), a = g.a / DX, b = g.b / DX, x0 = cx(d.x), y0 = cy(d.y);
        for (let j = Math.max(0, Math.floor(y0 - a - 1)); j < Math.min(NY, y0 + a + 1); j++) for (let i = Math.max(0, Math.floor(x0 - a - 1)); i < Math.min(NX, x0 + a + 1); i++) {
          const ex = i + 0.5 - x0, ey = j + 0.5 - y0, u = (ex * g.c - ey * g.s) / a, v = (ex * g.s + ey * g.c) / b;
          h[j * NX + i] += g.H * Math.max(0, 1 - u * u - v * v);
        }
      }
      return h;
    },
  };
}
