// The stretched sheet. Depth d (mm, positive into the clock) obeys a damped membrane equation,
//   d_tt = c^2 lap(d) + suction - damping d_t,
// and rests on what is behind it: a plate with one cavity per segment, so d <= floor(x, y). Nothing else shapes the digits.
// The visible face is the underside smoothed over the thickness of the rubber.
import { GRID, SEGMENTS, DIGIT, SHEET } from './config.js';

/** Depth of what lies behind the sheet, and which segment (0-27, 255 = plate) each cell belongs to. */
export function buildCavities() {
  const { nx, ny, h } = GRID, u = DIGIT.unit, floor = new Float32Array(nx * ny), seg = new Uint32Array(nx * ny).fill(255);
  const W = (2 * DIGIT.w + DIGIT.gapX) * u, H = (2 * DIGIT.h + DIGIT.gapY) * u;
  for (let d = 0; d < 4; d++) {
    const ox = (nx * h - W) / 2 + (d % 2) * (DIGIT.w + DIGIT.gapX) * u, oy = (ny * h - H) / 2 + (d >> 1) * (DIGIT.h + DIGIT.gapY) * u;
    SEGMENTS.forEach((poly, s) => {
      const P = poly.map(([x, y]) => [(ox + x * u) / h, (oy + y * u) / h]), xs = P.map(p => p[0]), ys = P.map(p => p[1]);
      for (let j = Math.floor(Math.min(...ys)); j <= Math.max(...ys); j++) for (let i = Math.floor(Math.min(...xs)); i <= Math.max(...xs); i++) {
        const x = i + 0.5, y = j + 0.5; let inside = Infinity;
        for (let k = 0; k < P.length; k++) {                       // convex outline: distance to the nearest edge line
          const [ax, ay] = P[k], [bx, by] = P[(k + 1) % P.length], L = Math.hypot(bx - ax, by - ay);
          inside = Math.min(inside, ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / L);
        }
        if (inside > 0) { floor[j * nx + i] = Math.min(inside * h * SHEET.wall, SHEET.cavity); seg[j * nx + i] = d * 7 + s; }
      }
    });
  }
  return { floor, seg };
}

const stepWGSL = /* wgsl */`
const NX = ${GRID.nx}u; const NY = ${GRID.ny}u;
struct P { suction: array<vec4f, 7>, c2: f32, damping: f32, load: f32, pad: f32 };
@group(0) @binding(0) var<uniform> u: P;
@group(0) @binding(1) var<storage, read> a: array<vec2f>;        // depth, speed
@group(0) @binding(2) var<storage, read_write> b: array<vec2f>;
@group(0) @binding(3) var<storage, read> bed: array<vec2f>;      // floor depth, segment
fn d(x: u32, y: u32) -> f32 { return a[y * NX + x].x; }
@compute @workgroup_size(16, 16) fn main(@builtin(global_invocation_id) g: vec3u) {
  let i = g.y * NX + g.x;
  if (g.x == 0u || g.y == 0u || g.x == NX - 1u || g.y == NY - 1u) { b[i] = vec2f(0.0); return; }
  let s = a[i]; let w = bed[i];
  // nine-point Laplacian: the same in every direction, so slanted ends behave like straight ones
  let lap = (4.0 * (d(g.x - 1u, g.y) + d(g.x + 1u, g.y) + d(g.x, g.y - 1u) + d(g.x, g.y + 1u))
    + d(g.x - 1u, g.y - 1u) + d(g.x + 1u, g.y - 1u) + d(g.x - 1u, g.y + 1u) + d(g.x + 1u, g.y + 1u) - 20.0 * s.x) / 6.0;
  var suction = 0.0;
  if (w.y < 28.0) { let k = u32(w.y); suction = u.suction[k / 4u][k % 4u]; }
  var v = s.y + u.c2 * lap + u.load * suction - u.damping * s.y;
  var x = s.x + v;
  if (x > w.x) { x = w.x; v = 0.0; }                             // lies against the plate or the cavity
  b[i] = vec2f(x, v);
}`;

const smoothWGSL = /* wgsl */`
const NX = ${GRID.nx}; const NY = ${GRID.ny};
@group(0) @binding(0) var<storage, read> a: array<vec2f>;
@group(0) @binding(1) var<storage, read_write> b: array<vec2f>;
@group(0) @binding(2) var outTex: texture_storage_2d<rgba16float, write>;
override vertical = false; override sigma = 1.8;
@compute @workgroup_size(16, 16) fn main(@builtin(global_invocation_id) g: vec3u) {
  let p = vec2i(g.xy); let dir = select(vec2i(1, 0), vec2i(0, 1), vertical);
  var s = 0.0; var w = 0.0;
  for (var k = -7; k <= 7; k++) {
    let q = clamp(p + dir * k, vec2i(0), vec2i(NX - 1, NY - 1)); let f = exp(-0.5 * f32(k * k) / (sigma * sigma));
    s += f * a[q.y * NX + q.x].x; w += f;
  }
  s /= w; b[p.y * NX + p.x] = vec2f(s, 0.0);
  if (vertical) { textureStore(outTex, p, vec4f(s, 0.0, 0.0, 1.0)); }
}`;

export function createSheet(device) {
  const { nx, ny } = GRID, n = nx * ny, S = GPUBufferUsage.STORAGE, C = GPUBufferUsage.COPY_DST, R = GPUBufferUsage.COPY_SRC;
  const buf = (size, usage) => device.createBuffer({ size, usage });
  const { floor, seg } = buildCavities(), bedData = new Float32Array(2 * n);
  for (let i = 0; i < n; i++) { bedData[2 * i] = floor[i]; bedData[2 * i + 1] = seg[i]; }
  const state = [buf(8 * n, S | C | R), buf(8 * n, S | C | R)], bed = buf(8 * n, S | C), tmp = [buf(8 * n, S | R), buf(8 * n, S | R)];
  device.queue.writeBuffer(bed, 0, bedData);
  const u = new Float32Array(32), ub = buf(128, GPUBufferUsage.UNIFORM | C);
  u[28] = SHEET.wave ** 2; u[29] = SHEET.damping;
  const half = 50 * DIGIT.unit / GRID.h;                            // half the width of a segment, in cells
  u[30] = SHEET.pull * u[28] * 2 / (half * half);
  const height = device.createTexture({ size: [nx, ny], format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
  const pipe = (code, constants) => device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code }), constants } });
  const step = pipe(stepWGSL), sigma = SHEET.thickness / GRID.h, blur = [0, 1].map(v => pipe(smoothWGSL, { vertical: v, sigma }));
  const bind = (p, list) => device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: list.map((r, binding) => ({ binding, resource: r })) });
  const B = b => ({ buffer: b });
  const stepBind = [0, 1].map(i => bind(step, [B(ub), B(state[i]), B(state[1 - i]), B(bed)]));
  const blurBind = [bind(blur[0], [B(state[0]), B(tmp[0]), height.createView()]), bind(blur[1], [B(tmp[0]), B(tmp[1]), height.createView()])];
  let owed = 0;
  return {
    height, state, face: tmp[1], floor, seg,
    /** Encode dt seconds of motion with the given suction (0-1 per segment), then refresh the visible face. */
    encode(enc, dt, suction) {
      u.set(suction); device.queue.writeBuffer(ub, 0, u);
      owed += dt * SHEET.steps;
      const pairs = Math.floor(owed / 2); owed -= 2 * pairs;        // in pairs, so the result is always in state[0]
      const pass = enc.beginComputePass(), X = nx / 16, Y = ny / 16;
      pass.setPipeline(step);
      for (let k = 0; k < 2 * pairs; k++) { pass.setBindGroup(0, stepBind[k & 1]); pass.dispatchWorkgroups(X, Y); }
      for (const k of [0, 1]) { pass.setPipeline(blur[k]); pass.setBindGroup(0, blurBind[k]); pass.dispatchWorkgroups(X, Y); }
      pass.end();
    },
    async read(which = tmp[1]) {
      const out = buf(8 * n, C | GPUBufferUsage.MAP_READ), e = device.createCommandEncoder();
      e.copyBufferToBuffer(which, 0, out, 0, 8 * n); device.queue.submit([e.finish()]);
      await out.mapAsync(GPUMapMode.READ); const a = new Float32Array(out.getMappedRange().slice(0)); out.destroy();
      return Float32Array.from({ length: n }, (_, i) => a[2 * i]);
    },
  };
}
