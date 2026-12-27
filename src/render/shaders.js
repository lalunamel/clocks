// WGSL for the ferrofluid renderer. No procedural fluid detail here: fluid geometry comes only from the state texture.
import { CNX, CNY, COARSE, ZS } from '../solver/shaders.wgsl.js';
import { NX, NY, DX, W, H, DEPTH, COLS, ROWS, PITCH, SCALE, POLE_Z, RING_IN, RING_OUT } from '../config.js';

export const H0 = 0.35;                 // mm: below this there is no visible fluid (precursor film)
// The drawn outline (shapeWGSL): its level in thick fluid and in thin features, and the Gaussian that the heights near an
// outline are smoothed with (sigma in cells, to +-SHAPE_R).
const L_THICK = 0.7, L_THIN = 0.3, SHAPE_SIGMA = 1.5, SHAPE_R = 4;
const EDGE_R = 1.8;                     // mm: the radius the fluid rounds off with where it meets a wall or the floor
export const GLASS_Z = DEPTH + 1.5;     // front glass reflection plane

const COMMON = /* wgsl */`
const NX = ${NX}.0; const NY = ${NY}.0; const DX = ${DX};
const W = ${W}; const H = ${H}; const DEPTH = ${DEPTH.toFixed(3)};
const H0 = ${H0}; const GLASS_Z = ${GLASS_Z};
struct U {
  viewProj: mat4x4f,
  eye: vec4f,      // xyz eye, w time
  right: vec4f,    // xyz * tan(fov/2) * aspect
  up: vec4f,       // xyz * tan(fov/2)
  fwd: vec4f,
  res: vec4f,      // w, h, 1/w, 1/h
  opt: vec4f,      // xray, quality, near, far
  sub: vec4f,      // x: mesh subdivisions per wet cell
  fa: vec4f,       // field view: x intensity (0 = off), y Langevin a = 3(muR-1)/Ms, z Ms, w (2/mu0)(1+1/muR)
  fb: vec4f,       // x sigma, y drho g
}
`;

// ---- the drawn height field, worked out once per frame from the state ----
// The solver's height jumps from nothing to 1-2 mm within one cell at a contact line (the foot cell is either empty or holds
// at least 0.8 mm), so a level set of it moves in steps: ridges along a nearly level edge, facets round a blob. Here the
// heights near an outline, and only there, are smoothed over a few cells and the outline is taken at a higher level, where
// that lies about where it did. Thin features (no thick core within 3 cells) get a light smoothing and a low level, so that
// drops and necks neither vanish nor swell. Guards keep narrow gaps open. Output: r = height s (mm), g = outline level L.
// Everything is continuous in h, so nothing pops between frames. Nothing here goes back to the solver.
const SW = Array.from({ length: 2 * SHAPE_R + 1 }, (_, k) => Math.exp(-((k - SHAPE_R) ** 2) / (2 * SHAPE_SIGMA ** 2)));
const swSum = SW.reduce((a, b) => a + b, 0);
const shapeCommon = /* wgsl */`
const SW = array<f32, ${2 * SHAPE_R + 1}>(${SW.map(w => (w / swSum).toFixed(8)).join(', ')});
fn at(t: texture_2d<f32>, p: vec2i) -> vec4f { return textureLoad(t, clamp(p, vec2i(0), vec2i(${NX - 1}, ${NY - 1})), 0); }
fn ht(t: texture_2d<f32>, p: vec2i) -> f32 { let h = at(t, p).r; if (!(h >= 0.0 && h < 40.0)) { return 0.0; } return h; }
`;
// along x: r Gaussian of h, g Gaussian of "is there fluid", b largest and a smallest h of the three round the cell
const shapeX = shapeCommon + /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let p = vec2i(id.xy);
  var g = 0.0; var c = 0.0; var hi = 0.0; var lo = 40.0;
  for (var k = -${SHAPE_R}; k <= ${SHAPE_R}; k++) {
    let h = ht(src, p + vec2i(k, 0));
    g += SW[k + ${SHAPE_R}] * h; c += SW[k + ${SHAPE_R}] * smoothstep(0.1, 0.7, h);
    if (abs(k) <= 1) { hi = max(hi, h); lo = min(lo, h); }
  }
  textureStore(dst, p, vec4f(g, c, hi, lo));
}`;
// along y: the same, so r and g are 2D Gaussians, b the largest and a the smallest h of the 3 x 3 round the cell
const shapeY = shapeCommon + /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let p = vec2i(id.xy);
  var g = 0.0; var c = 0.0; var hi = 0.0; var lo = 40.0;
  for (var k = -${SHAPE_R}; k <= ${SHAPE_R}; k++) {
    let v = at(src, p + vec2i(0, k));
    g += SW[k + ${SHAPE_R}] * v.r; c += SW[k + ${SHAPE_R}] * v.g;
    if (abs(k) <= 1) { hi = max(hi, v.b); lo = min(lo, v.a); }
  }
  textureStore(dst, p, vec4f(g, c, hi, lo));
}`;
const shapeOut = shapeCommon + /* wgsl */`
@group(0) @binding(0) var state: texture_2d<f32>;
@group(0) @binding(1) var sm: texture_2d<f32>;
@group(0) @binding(2) var dst: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let p = vec2i(id.xy);
  let h = ht(state, p);
  let b = at(sm, p);
  if (b.g <= 0.0) { textureStore(dst, p, vec4f(h, ${L_THIN.toFixed(3)}, 0.0, 0.0)); return; }   // nothing near
  // thick: within 3 cells of a cell whose whole 3 x 3 holds deep fluid
  var core = 0.0;
  for (var j = -3; j <= 3; j += 3) { for (var i = -3; i <= 3; i += 3) { core = max(core, at(sm, p + vec2i(i, j)).a); } }
  let thick = smoothstep(0.8, 2.2, core);
  var s3 = 0.0;
  for (var j = -1; j <= 1; j++) { for (var i = -1; i <= 1; i++) {
    s3 += select(0.2, 0.6, i == 0) * select(0.2, 0.6, j == 0) * ht(state, p + vec2i(i, j));
  } }
  // a dry cell with fluid on both sides is a gap: leave it
  var gap = 0.0;
  var D = array<vec2i, 4>(vec2i(2, 0), vec2i(0, 2), vec2i(1, 1), vec2i(1, -1));
  for (var k = 0; k < 4; k++) { gap = max(gap, min(ht(state, p + D[k]), ht(state, p - D[k]))); }
  let guard = smoothstep(0.4, 1.2, gap) * (1.0 - smoothstep(0.1, 0.8, h));
  let edge = 1.0 - smoothstep(0.8, 0.98, b.g);             // inside a body the heights are the solver's own
  var s = mix(h, mix(s3, b.r, thick), edge * (1.0 - guard));
  s = min(s, max(h, min(0.4 * b.b, 1.2)));                 // the outline moves out by about a cell at most
  textureStore(dst, p, vec4f(s, mix(${L_THIN.toFixed(3)}, ${L_THICK.toFixed(3)}, thick), 0.0, 0.0));
}`;
export const shapeWGSL = [shapeX, shapeY, shapeOut];

// ---- the fluid surface, defined once: cubic B-spline of (s, L), then lifted into a rounded meniscus ----
// g is in cell units (texel centres at k+0.5). z = surf(s, L, X); the surface is (X, z): a height field, which cannot fold.
const surfWGSL = (name) => /* wgsl */`
const LIFT_C = 0.14; const EDGE_R = ${EDGE_R.toFixed(3)};
const Z_SOFT = ${Math.min(1.2, DEPTH * 0.2).toFixed(3)};      // mm below the front glass over which the fluid flattens onto it
fn lift(s: f32, L: f32) -> vec3f {          // height, d(height)/ds, d(height)/dL
  if (s <= L) { return vec3f(0.0); }
  let s2 = s * s; let L3 = L * L * L;
  let e = s2 - L3 * L / s2;                 // nothing at the outline, s^2 well inside
  let q = e + LIFT_C; let r = sqrt(q);
  let de = (0.5 * e + LIFT_C) / (q * r);
  return vec3f(e / r, de * (2.0 * s + 2.0 * L3 * L / (s2 * s)), -de * 4.0 * L3 / s2);
}
fn rounded(d: f32) -> vec2f {               // quarter circle of radius EDGE_R at distance d from a wall: factor, d/dd
  let t = clamp(d / EDGE_R, 0.002, 1.0); let r = sqrt(t * (2.0 - t));
  return vec2f(r, (1.0 - t) / (r * EDGE_R));
}
struct Surf { z: f32, dx: f32, dy: f32 }
// height and slopes (per mm) at panel point xy, from s, L and their slopes
fn surf(xy: vec2f, s: vec2f, sx: vec2f, sy: vec2f) -> Surf {
  let l = lift(s.x, s.y);
  var z = l.x; var zx = l.y * sx.x + l.z * sx.y; var zy = l.y * sy.x + l.z * sy.y;
  // round against the side walls, the floor and the ceiling
  let rx = rounded(W * 0.5 - abs(xy.x)); let ry = rounded(H * 0.5 - abs(xy.y));
  zx = zx * rx.x * ry.x - z * rx.y * ry.x * sign(xy.x);
  zy = zy * rx.x * ry.x - z * ry.y * rx.x * sign(xy.y);
  z *= rx.x * ry.x;
  // and flatten softly onto the front glass
  let a = DEPTH - Z_SOFT;
  if (z > a) { let t = tanh((z - a) / Z_SOFT); z = a + Z_SOFT * t; zx *= 1.0 - t * t; zy *= 1.0 - t * t; }
  return Surf(z, zx, zy);
}
fn texel(p: vec2i) -> vec2f {               // s, L
  return textureLoad(${name}, clamp(p, vec2i(0), vec2i(${NX - 1}, ${NY - 1})), 0).rg;
}
fn weights(f: f32) -> vec4f {
  let f2 = f * f; let f3 = f2 * f;
  return vec4f(1.0 - 3.0 * f + 3.0 * f2 - f3, 4.0 - 6.0 * f2 + 3.0 * f3, 1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3, f3) / 6.0;
}
fn dweights(f: f32) -> vec4f {
  let f2 = f * f;
  return vec4f(-1.0 + 2.0 * f - f2, -4.0 * f + 3.0 * f2, 1.0 + 2.0 * f - 3.0 * f2, f2) * 0.5;
}
`;

const frameWGSL = /* wgsl */`
struct FV { @builtin(position) pos: vec4f, @location(0) n: vec3f, @location(1) p: vec3f }
@vertex fn vsFrame(@location(0) p: vec3f, @location(1) n: vec3f) -> FV {
  var o: FV; o.pos = u.viewProj * vec4f(p, 1.0); o.n = n; o.p = p; return o;
}
@fragment fn fsFrame(v: FV) -> @location(0) vec4f {
  // the rear panel is shaded analytically: hide any frame geometry that lies behind it
  if (v.p.z < -0.01 && u.eye.z > 0.0) {
    let q = u.eye.xy + (v.p.xy - u.eye.xy) * (u.eye.z / (u.eye.z - v.p.z));
    if (abs(q.x) < W * 0.5 && abs(q.y) < H * 0.5) { discard; }
  }
  return vec4f(-2.0, normalize(v.n));
}
`;

// ---- wet-cell list: only cells whose B-spline support holds fluid get geometry ----
export const cullWGSL = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var shape: texture_2d<f32>;
@group(0) @binding(2) var<storage, read_write> all_: array<u32>;
@group(0) @binding(3) var<storage, read_write> vis: array<u32>;
@group(0) @binding(4) var<storage, read_write> args: array<atomic<u32>, 10>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x > ${NX}u || id.y > ${NY}u) { return; }
  let c = vec2i(id.xy) - vec2i(1);
  var m = -1.0;
  for (var b = -1; b <= 2; b++) { for (var a = -1; a <= 2; a++) {
    let v = textureLoad(shape, clamp(c + vec2i(a, b), vec2i(0), vec2i(${NX - 1}, ${NY - 1})), 0);
    m = max(m, v.r - v.g);
  } }
  if (m <= 0.01) { return; }
  let cell = id.x | (id.y << 16u);
  all_[atomicAdd(&args[1], 1u)] = cell;
  // conservative frustum test
  let p = vec4f((f32(c.x) + 1.0 - NX * 0.5) * DX, (NY * 0.5 - f32(c.y) - 1.0) * DX, 4.0, 1.0);
  let q = u.viewProj * p;
  let M = u.viewProj;
  let mx = 14.0 * length(vec3f(M[0].x, M[1].x, M[2].x));
  let my = 14.0 * length(vec3f(M[0].y, M[1].y, M[2].y));
  if (abs(q.x) < q.w + mx && abs(q.y) < q.w + my) { vis[atomicAdd(&args[6], 1u)] = cell; }
}
`;

// ---- geometry: fluid mesh (G-buffer + top-down height map) and frame mesh ----
export const geomWGSL = COMMON + surfWGSL('shape') + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var shape: texture_2d<f32>;
@group(0) @binding(2) var<storage, read> cells: array<u32>;

struct V { @builtin(position) pos: vec4f, @location(0) g: vec2f, @location(1) h: f32 }

struct P { q: vec3f, g: vec2f, s: f32 }
fn vert(vi: u32, ii: u32, n: u32) -> P {
  let cell = cells[ii];
  let c = vec2i(i32(cell & 0xffffu), i32(cell >> 16u)) - vec2i(1);
  let f = vec2f(f32(vi % (n + 1u)), f32(vi / (n + 1u))) / f32(n);
  // evaluate on the lattice point itself so that neighbouring cells agree exactly
  let gg = vec2f(c) + 0.5 + f;
  let g = clamp(gg, vec2f(0.0), vec2f(NX, NY));
  let p = g - 0.5; let i = floor(p); let fr = p - i;
  let wx = weights(fr.x); let wy = weights(fr.y);
  var v = vec2f(0.0);
  for (var b = 0; b < 4; b++) {
    var row = vec2f(0.0);
    for (var a = 0; a < 4; a++) { row += wx[a] * texel(vec2i(i) + vec2i(a - 1, b - 1)); }
    v += wy[b] * row;
  }
  let xy = vec2f((g.x - NX * 0.5) * DX, (NY * 0.5 - g.y) * DX);
  return P(vec3f(xy, surf(xy, v, vec2f(0.0), vec2f(0.0)).z), g, v.x - v.y);
}

@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> V {
  let p = vert(vi, ii, u32(u.sub.x));
  var o: V; o.pos = u.viewProj * vec4f(p.q, 1.0); o.g = p.g; o.h = p.s;
  return o;
}
struct FO { @location(0) g: vec4f, @builtin(sample_mask) mask: u32 }
@fragment fn fs(v: V) -> FO {
  let fw = max(fwidth(v.h), 0.004);
  let cov = clamp((v.h - 0.012) / fw + 0.5, 0.0, 1.0);     // h: s - L, nothing at the outline
  let n = u32(round(cov * 4.0));
  if (n == 0u) { discard; }
  var o: FO;
  o.g = vec4f(floor(v.g.x), fract(v.g.x), floor(v.g.y), fract(v.g.y));
  var m = array<u32, 5>(0u, 1u, 9u, 11u, 15u);
  o.mask = m[n];
  return o;
}

// top-down orthographic height of the surface (max blend)
@vertex fn vsTop(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> V {
  let p = vert(vi, ii, 1u);
  var o: V; o.pos = vec4f(p.q.x / (W * 0.5), p.q.y / (H * 0.5), 0.5, 1.0); o.g = vec2f(p.q.z, 0.0); o.h = p.s;
  return o;
}
@fragment fn fsTop(v: V) -> @location(0) vec4f {
  if (v.h < 0.012) { discard; }
  return vec4f(v.g.x, 0.0, 0.0, 1.0);
}
` + frameWGSL;

// ---- separable-ish blur of the height map ----
export const blurWGSL = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var dst: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(dst);
  if (id.x >= size.x || id.y >= size.y) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(size);
  let t = 1.0 / vec2f(textureDimensions(src));
  // 13-tap downsample + widen
  var s = textureSampleLevel(src, smp, uv, 0.0).r * 0.16;
  for (var k = 0; k < 6; k++) {
    let a = f32(k) * 1.0471976;
    s += textureSampleLevel(src, smp, uv + vec2f(cos(a), sin(a)) * t * 1.5, 0.0).r * 0.08;
    s += textureSampleLevel(src, smp, uv + vec2f(cos(a + 0.5236), sin(a + 0.5236)) * t * 3.1, 0.0).r * 0.06;
  }
  textureStore(dst, id.xy, vec4f(s, 0.0, 0.0, 1.0));
}
`;

// ---- fullscreen deferred shading ----
export const shadeWGSL = COMMON + surfWGSL('texS') + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var gbuf: texture_multisampled_2d<f32>;
@group(0) @binding(2) var gdepth: texture_depth_multisampled_2d;
@group(0) @binding(3) var texS: texture_2d<f32>;
@group(0) @binding(6) var zmap: texture_2d<f32>;
@group(0) @binding(7) var zblur1: texture_2d<f32>;
@group(0) @binding(8) var zblur2: texture_2d<f32>;
@group(0) @binding(9) var lin: sampler;
@group(0) @binding(10) var<storage, read> currents: array<f32>;

@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 0.0, 1.0);
}

// ---------- studio environment (analytic) ----------
fn box(x: f32, half: f32, soft: f32) -> f32 { return 1.0 - smoothstep(half - soft, half + soft, abs(x)); }
// rectangular area light seen along d: centre direction c, half extents in tangent units
fn panelLight(d: vec3f, c: vec3f, half: vec2f, soft: f32) -> f32 {
  let n = normalize(c);
  let z = dot(d, n);
  if (z <= 0.05) { return 0.0; }
  let r = normalize(cross(vec3f(0.0, 1.0, 0.0), n));
  let t = cross(n, r);
  let p = vec2f(dot(d, r), dot(d, t)) / z;
  let e = box(p.x, half.x, soft) * box(p.y, half.y, soft);
  return e * (1.0 - 0.3 * dot(p / half, p / half) * 0.5);
}
fn env(d: vec3f, rough: f32) -> vec3f {
  let soft = 0.025 + rough * 0.9;
  // warm dim room, brighter ceiling, darker floor
  var c = mix(vec3f(0.055, 0.045, 0.038), vec3f(0.20, 0.185, 0.17), smoothstep(-0.5, 0.35, d.y));
  c += vec3f(0.12, 0.115, 0.11) * smoothstep(0.35, 1.0, d.y);
  // large softbox above, slightly front-left
  c += vec3f(1.0, 0.975, 0.95) * 7.0 * panelLight(d, vec3f(-0.12, 0.82, 0.52), vec2f(0.75, 0.30), soft);
  // strip light right, weaker strip left
  c += vec3f(0.92, 0.95, 1.0) * 5.0 * panelLight(d, vec3f(0.80, 0.08, 0.55), vec2f(0.09, 0.85), soft);
  c += vec3f(1.0, 0.9, 0.8) * 1.6 * panelLight(d, vec3f(-0.90, 0.0, 0.42), vec2f(0.14, 0.7), soft);
  // small key window upper-left front: the crisp glint on every dome
  c += vec3f(1.0, 0.98, 0.95) * 3.2 * panelLight(d, vec3f(-0.42, 0.40, 0.80), vec2f(0.13, 0.09), soft);
  return c;
}

// What the black liquid mirrors: a dark studio with a few narrow softboxes that fall off across their width.
fn strip(d: vec3f, c: vec3f, half: vec2f, soft: f32, grad: vec2f) -> f32 {
  let n = normalize(c);
  let z = dot(d, n);
  if (z <= 0.05) { return 0.0; }
  let r = normalize(cross(vec3f(0.0, 1.0, 0.0), n));
  let t = cross(n, r);
  let p = vec2f(dot(d, r), dot(d, t)) / z;
  let q = p / half;
  let e = box(p.x, half.x, soft) * box(p.y, half.y, soft);
  return e * clamp(0.6 + 0.4 * dot(q, grad), 0.08, 1.0) * (1.0 - 0.45 * min(dot(q, q) * 0.5, 1.0));
}
fn envF(d: vec3f, rough: f32) -> vec3f {
  let soft = 0.018 + rough * 0.6;
  var c = mix(vec3f(0.012, 0.0105, 0.0095), vec3f(0.07, 0.066, 0.062), smoothstep(-0.5, 0.9, d.y));
  // overhead softbox: hot along its lower edge, fading away upwards
  c += vec3f(1.0, 0.975, 0.95) * 9.0 * strip(d, vec3f(-0.08, 0.84, 0.54), vec2f(0.80, 0.30), soft, vec2f(0.0, -1.3));
  c += vec3f(0.92, 0.95, 1.0) * 7.0 * strip(d, vec3f(0.90, 0.10, 0.42), vec2f(0.10, 0.85), soft, vec2f(-1.2, 0.3));
  c += vec3f(1.0, 0.9, 0.8) * 3.5 * strip(d, vec3f(-0.93, 0.0, 0.34), vec2f(0.12, 0.70), soft, vec2f(1.2, 0.3));
  c += vec3f(1.0, 0.98, 0.95) * 8.0 * strip(d, vec3f(-0.36, 0.38, 0.85), vec2f(0.10, 0.07), soft, vec2f(0.0, 1.0));
  // broad scrim round the camera side: a graded sheen that models the faces turned to the viewer
  c += vec3f(1.5, 1.44, 1.38) * pow(max(dot(d, normalize(vec3f(-0.55, 0.60, 0.58))), 0.0), 5.0);
  return c;
}

// ---------- fluid sampling ----------
fn bspl(t: texture_2d<f32>, g: vec2f) -> vec4f {   // cubic B-spline with 4 bilinear taps; g in cell units
  let p = g - 0.5; let i = floor(p); let f = p - i;
  let f2 = f * f; let f3 = f2 * f;
  let w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
  let w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  let w3 = f3 / 6.0;
  let w2 = 1.0 - w0 - w1 - w3;
  let s0 = w0 + w1; let s1 = w2 + w3;
  let t0 = (i - 0.5 + w1 / s0) / vec2f(NX, NY);
  let t1 = (i + 1.5 + w3 / s1) / vec2f(NX, NY);
  return textureSampleLevel(t, lin, t0, 0.0) * (s0.x * s0.y)
       + textureSampleLevel(t, lin, vec2f(t1.x, t0.y), 0.0) * (s1.x * s0.y)
       + textureSampleLevel(t, lin, vec2f(t0.x, t1.y), 0.0) * (s0.x * s1.y)
       + textureSampleLevel(t, lin, t1, 0.0) * (s1.x * s1.y);
}
fn mapUV(p: vec2f) -> vec2f { return vec2f(p.x / W + 0.5, 0.5 - p.y / H); }
fn hz(p: vec2f) -> f32 { return textureSampleLevel(zmap, lin, mapUV(p), 0.0).r; }
fn hb1(p: vec2f) -> f32 { return textureSampleLevel(zblur1, lin, mapUV(p), 0.0).r; }
fn hb2(p: vec2f) -> f32 { return textureSampleLevel(zblur2, lin, mapUV(p), 0.0).r; }
// C2-smooth height map for ray marching: the raw texels have cliffs that alias into hatching
fn hs(p: vec2f) -> f32 { return bspl(zmap, mapUV(p) * vec2f(NX, NY)).r; }

// ---------- rear panel ----------
fn panelLum(p: vec2f) -> vec3f {
  let n = p / vec2f(W * 0.5, H * 0.5);
  var c = vec3f(1.22, 1.17, 1.07);
  c *= 1.04 - 0.10 * dot(n * n, vec2f(0.55, 0.45)) - 0.10 * pow(max(abs(n.x), abs(n.y)), 8.0);
  c *= 1.0 + 0.035 * n.y;
  return c;
}
fn panelShadowed(p: vec2f) -> vec3f {
  // contact occlusion + soft offset shadow of the light from above-left
  let b1 = hb1(p);
  var foot = 0.0;                      // tight seating shadow, only worth sampling next to fluid
  if (b1 > 0.01) { foot = smoothstep(0.0, 1.6, hs(p + vec2f(-0.15, 0.35))); }
  let contact = smoothstep(0.0, 2.4, b1);
  let near = smoothstep(0.0, 3.2, hb1(p + vec2f(-0.7, 1.5)));
  let cast_ = smoothstep(0.0, 3.4, hb2(p + vec2f(-1.7, 3.8)));
  let wide = smoothstep(0.0, 2.5, hb2(p));
  let occ = (1.0 - 0.22 * foot) * (1.0 - 0.50 * contact) * (1.0 - 0.34 * near) * (1.0 - 0.56 * cast_) * (1.0 - 0.22 * wide);
  return panelLum(p) * pow(vec3f(occ), vec3f(0.96, 1.0, 1.06));
}

fn fresnel(c: f32, f0: f32) -> f32 { let m = 1.0 - clamp(c, 0.0, 1.0); let m2 = m * m; return f0 + (1.0 - f0) * m2 * m2 * m; }

// reflected ray inside the tank: other spikes, the white panel (grazing, near the base), else the studio.
// The height map is marched as a soft cone: the penumbra widens with distance, so no step edges show.
fn traceEnv(P: vec3f, R: vec3f, N: vec3f) -> vec3f {
  let q = u.opt.y;
  let steps = select(select(11, 9, q < 1.5), 7, q < 0.5);
  let grow = select(select(1.38, 1.5, q < 1.5), 1.75, q < 0.5);
  var t = 0.4; var hit = 0.0; var hq = vec3f(0.0);
  let O = P + N * 0.25;
  // where the map is smoothed the start point can lie below it: ignore that much nearby
  let d0 = max(hs(P.xy) - P.z, 0.0);
  for (var i = 0; i < steps; i++) {
    let Q = O + R * t;
    if (Q.z <= 0.0 || Q.z > DEPTH) { break; }
    let d = hs(Q.xy) - Q.z - d0 * exp(-t * 0.5);
    let a = smoothstep(-0.1, 0.35 + t * 0.4, d);
    if (a > hit) { hit = a; hq = Q; }
    if (hit >= 1.0) { break; }
    t = t * grow + 0.08;
  }
  var far = envF(R, 0.02);
  if (R.z < 0.0) {
    let tp = O.z / max(-R.z, 1e-3);
    let pp = O.xy + R.xy * tp;
    let inside = box(pp.x, W * 0.5, 1.0) * box(pp.y, H * 0.5, 1.0);
    let pick = smoothstep(0.02, 0.3, -R.z) * (1.0 - smoothstep(0.45, 0.95, -R.z) * 0.6) * exp(-max(P.z - 0.5, 0.0) / 2.2);
    far = mix(far, panelShadowed(pp) * 0.8, inside * pick);
  }
  if (hit > 0.0) {
    // neighbouring fluid: black with a weak second bounce off its own surface
    let e = 0.6;
    let gx = hs(hq.xy + vec2f(e, 0.0)) - hs(hq.xy - vec2f(e, 0.0));
    let gy = hs(hq.xy + vec2f(0.0, e)) - hs(hq.xy - vec2f(0.0, e));
    let n2 = normalize(vec3f(-gx, -gy, 2.0 * e));
    let R2 = reflect(R, n2);
    let c2 = envF(R2, 0.1) * fresnel(dot(n2, -R), 0.035) + vec3f(0.003, 0.0026, 0.0022);
    far = mix(far, c2, hit);
  }
  return far;
}

fn shadeFluid(g: vec2f, V: vec3f) -> vec3f {
  // exact value and derivatives of the surface the mesh approximates
  let p = g - 0.5; let i = floor(p); let f = p - i;
  let wx = weights(f.x); let wy = weights(f.y); let dwx = dweights(f.x); let dwy = dweights(f.y);
  var v = vec2f(0.0); var vx = vec2f(0.0); var vy = vec2f(0.0);
  for (var b = 0; b < 4; b++) {
    var row = vec2f(0.0); var drow = vec2f(0.0);
    for (var a = 0; a < 4; a++) {
      let s = texel(vec2i(i) + vec2i(a - 1, b - 1));
      row += wx[a] * s; drow += dwx[a] * s;
    }
    v += wy[b] * row; vx += wy[b] * drow; vy += dwy[b] * row;
  }
  vx /= DX; vy /= -DX;                 // per mm; texel y runs downwards
  let xy = vec2f((g.x - NX * 0.5) * DX, (NY * 0.5 - g.y) * DX);
  let f_ = surf(xy, v, vx, vy);
  let P = vec3f(xy, f_.z);
  var N = normalize(vec3f(-f_.dx, -f_.dy, 1.0));
  let ndv = dot(N, V);
  if (ndv < 0.04) { N = normalize(N + V * (0.04 - ndv)); }   // grazing: keep a valid reflection
  let NV = max(dot(N, V), 0.04);
  let R = reflect(-V, N);
  let h = f_.z + H0;                   // thickness for the light through thin films and rims

  // ambient occlusion between spikes
  let q = P + N * 1.6;
  let occ1 = clamp((hb1(q.xy) - q.z + 0.5) / 2.4, 0.0, 1.0);
  let q2 = P + N * 4.0;
  let occ2 = clamp((hb2(q2.xy) - q2.z + 0.5) / 4.0, 0.0, 1.0);
  let ao = (1.0 - 0.75 * occ1) * (1.0 - 0.5 * occ2);

  let F = min(fresnel(NV, 0.04), 0.6);
  let spec = traceEnv(P, R, N) * F * mix(1.0, ao, 0.35);

  // body: nearly black, a whisper of brown from bounce light
  var col = vec3f(0.0036, 0.0028, 0.0024) * (0.4 + 0.6 * ao) + spec;

  // thin films transmit the backlight as dark amber
  let thick = max(h - 0.15, 0.0) / max(N.z, 0.5);
  let T = exp(-thick * vec3f(4.5, 7.5, 11.0));
  col += panelShadowed(xy) * T * 0.3 * (1.0 - F);
  return col;
}

// ---------- electromagnets behind the panel ----------
// Pot magnets: steel cup (return ring RING_IN..RING_OUT), copper winding, iron centre pole. Antialiased analytically:
// px is the pixel footprint in mm; material boundaries are filtered and each silhouette gets partial coverage.
const POLE_Z = ${POLE_Z.toFixed(2)}; const RING_IN = ${RING_IN.toFixed(2)}; const RING_OUT = ${RING_OUT.toFixed(2)};
const CORE_R = ${(2.7 * SCALE).toFixed(3)}; const S = ${SCALE.toFixed(5)};
// cheap room for the metal behind the panel: the same overhead box and right strip, without their rectangles
fn envMetal(d: vec3f) -> vec3f {
  let a = max(dot(d, vec3f(-0.12, 0.83, 0.54)), 0.0); let b = max(dot(d, vec3f(0.82, 0.08, 0.56)), 0.0);
  let a4 = a * a * a * a; let b4 = b * b * b * b; let b16 = b4 * b4 * b4 * b4;
  return vec3f(0.07, 0.062, 0.055) + vec3f(0.08) * max(d.y, 0.0) + vec3f(2.2, 2.15, 2.1) * a4 * a4 * a4 + vec3f(1.6, 1.68, 1.8) * b16;
}
fn curAt(id: vec2f) -> f32 { return currents[(${ROWS - 1} - i32(id.y)) * ${COLS} + i32(id.x)]; }
fn aaStep(edge: f32, x: f32, px: f32) -> f32 { return clamp((x - edge) / px + 0.5, 0.0, 1.0); }
fn capFace(q: vec2f, rd: vec3f, cur: f32, px: f32) -> vec3f {
  let r = length(q);
  let dir = q / max(r, 1e-3);
  let hot = vec3f(1.0, 0.33, 0.06) * cur * cur;
  let L = normalize(vec3f(-0.3, 0.6, 0.75));
  let steel = vec3f(0.10, 0.105, 0.115);
  let ww = aaStep(CORE_R, r, px); let wr = aaStep(RING_IN, r, px);
  var col = vec3f(0.0);
  if (ww < 1.0) {   // centre pole: turned iron with a fixing screw
    let n0 = normalize(vec3f(q * 0.12, 1.0));
    var pole = steel * (0.3 + 0.7 * max(dot(n0, L), 0.0)) + envMetal(reflect(rd, n0)) * 0.22 + hot * 0.06;
    pole *= 0.93 + 0.07 * mix(cos(r * (11.0 / S)), 0.0, clamp(px * 3.5 / S - 0.3, 0.0, 1.0));
    col = mix(vec3f(0.012), pole, aaStep(0.6 * S, r, px)) * (1.0 - ww);
  }
  if (ww > 0.0 && wr < 1.0) {   // winding: concentric copper turns, crowned
    let turns = mix(0.5 + 0.5 * cos(r * (9.0 / S)), 0.5, clamp(px * 3.0 / S - 0.3, 0.0, 1.0));
    let crown = clamp((r - 0.5 * (CORE_R + RING_IN)) / (0.5 * (RING_IN - CORE_R)), -1.0, 1.0);
    let nw = normalize(vec3f(dir * crown * 0.7, 1.0));
    let cu = vec3f(0.92, 0.45, 0.22);
    var w = cu * (0.06 + 0.2 * max(dot(nw, L), 0.0)) * (0.55 + 0.6 * turns) + envMetal(reflect(rd, nw)) * cu * 0.2 * (0.4 + turns);
    w += hot * (0.7 + 0.9 * turns) * 1.25;
    w *= 1.0 - 0.6 * (1.0 - smoothstep(0.0, 0.7 * S, min(r - CORE_R, RING_IN - r)));   // shaded in the slot
    col += w * ww * (1.0 - wr);
  }
  if (wr > 0.0) {   // cup rim: ground steel ring with rounded edges
    let t = clamp((r - 0.5 * (RING_IN + RING_OUT)) / (0.5 * (RING_OUT - RING_IN)), -1.0, 1.0);
    let nr = normalize(vec3f(dir * t * t * t * 1.4, 1.0));
    col += (steel * (0.5 + 0.8 * max(dot(nr, L), 0.0)) + envMetal(reflect(rd, nr)) * 0.3 + hot * 0.05) * wr;
  }
  return col;
}
fn magnets(ro: vec3f, rd: vec3f) -> vec3f {
  let px = max(length((u.eye.xyz - ro) - rd * ((ro.z - POLE_Z) / rd.z)) * 2.0 * length(u.up.xyz) * u.res.w, 0.02);
  var col = vec3f(0.0); var left = 1.0;     // front to back, until the pixel is covered
  var prev = vec2f(-100.0);
  for (var k = 0; k < 3; k++) {       // cups under the ray at three depths (orbit angle is limited)
    let g = ro.xy + rd.xy * (((-4.0 - 8.0 * f32(k)) * S - ro.z) / rd.z);
    let id = clamp(round(g / ${PITCH.toFixed(3)} + vec2f(${((COLS - 1) / 2).toFixed(1)}, ${((ROWS - 1) / 2).toFixed(1)})), vec2f(0.0), vec2f(${COLS - 1}.0, ${ROWS - 1}.0));
    if (all(id == prev)) { continue; }
    prev = id;
    let c = (id - vec2f(${((COLS - 1) / 2).toFixed(1)}, ${((ROWS - 1) / 2).toFixed(1)})) * ${PITCH.toFixed(3)};
    let cur = curAt(id);
    let o = ro.xy - c;
    let qf = o + rd.xy * ((POLE_Z - ro.z) / rd.z);
    let face = 1.0 - aaStep(RING_OUT, length(qf), px);
    if (face > 0.0) { col += capFace(qf, rd, cur, px) * face * left; left *= 1.0 - face; }
    if (left < 0.01) { return col; }
    // side of the cup: distance of the ray (in projection) from the axis gives its coverage
    let A = max(dot(rd.xy, rd.xy), 1e-7); let B = dot(o, rd.xy);
    let miss = sqrt(max(dot(o, o) - B * B / A, 0.0));
    let ts = (-B - sqrt(max(B * B - A * (dot(o, o) - RING_OUT * RING_OUT), 0.0))) / A;
    let zs = ro.z + rd.z * ts;
    let side = (1.0 - aaStep(RING_OUT, miss, px)) * aaStep(-21.0 * S, zs, px) * (1.0 - aaStep(POLE_Z, zs, px));
    if (side > 0.0) {
      let nrm = vec3f((o + rd.xy * ts) / RING_OUT, 0.0);
      let diff = 0.25 + 0.75 * max(dot(nrm, normalize(vec3f(-0.3, 0.6, 0.75))), 0.0);
      var s = vec3f(0.07, 0.074, 0.082) * diff + envMetal(reflect(rd, normalize(nrm))) * 0.12;
      s += vec3f(1.0, 0.33, 0.06) * cur * cur * 0.04;
      col += s * (0.45 + 0.55 * smoothstep(-21.0 * S, -8.0 * S, zs)) * side * left; left *= 1.0 - side;
      if (left < 0.01) { return col; }
    }
  }
  // back plate
  let back = ro.xy + rd.xy * ((-23.0 * S - ro.z) / rd.z);
  let cell = (fract(back / ${PITCH.toFixed(3)} + 0.5) - 0.5) * ${PITCH.toFixed(3)};
  let plate = vec3f(0.016, 0.03, 0.028) + envMetal(reflect(rd, vec3f(0.0, 0.0, 1.0))) * 0.03;
  return col + plate * (0.55 + 0.45 * smoothstep(RING_OUT, RING_OUT + 2.0 * S, length(cell))) * left;
}

// ---------- field view ----------
@group(0) @binding(11) var fieldTex: texture_2d<f32>;    // baked by fieldWGSL below: premultiplied colour over the back panel

// ---------- tank, frame, backdrop ----------
fn hash(p: vec2f) -> f32 { var q = fract(vec3f(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
fn vnoise(p: vec2f) -> f32 {
  let i = floor(p); let f = fract(p); let s = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2f(1, 0)), s.x), mix(hash(i + vec2f(0, 1)), hash(i + vec2f(1, 1)), s.x), s.y);
}
fn aluminium(P: vec3f, N: vec3f, V: vec3f, px: f32) -> vec3f {
  let o = vec2f(abs(P.x) - W * 0.5, abs(P.y) - H * 0.5);
  let vertical = o.x > o.y;
  var T = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vertical);
  T = normalize(T - N * dot(T, N) + vec3f(1e-5, 2e-5, 3e-5));
  let B = cross(N, T);
  // brushing: long streaks along the bar, filtered by pixel footprint
  let s = select(vec2f(P.x, P.y + P.z * 1.7), vec2f(P.y, P.x + P.z * 1.7), vertical);
  var streak = (vnoise(vec2f(s.x * 0.06, s.y * 7.0)) - 0.5) * clamp(2.0 - px * 14.0, 0.15, 1.0);
  streak += (vnoise(vec2f(s.x * 0.025 + 7.0, s.y * 2.2)) - 0.5) * 0.8 * clamp(1.5 - px * 0.7, 0.0, 1.0);
  streak += (vnoise(vec2f(s.x * 0.012, s.y * 0.55)) - 0.5) * 0.35;
  var sum = vec3f(0.0);
  for (var k = -3; k <= 3; k++) {
    let a = (f32(k) + streak * 0.8) * 0.13;
    let n2 = normalize(N + B * a);
    let R = reflect(-V, n2);
    // rotate a little along the bar so the lengthwise falloff stays soft
    sum += env(R, 0.28) * (1.0 - abs(f32(k)) * 0.2);
  }
  sum /= 4.6;
  let base = vec3f(0.79, 0.795, 0.81);
  // broad studio gradient across the face
  let grad = 0.30 + 0.09 * sin(P.x * 0.017 + P.y * 0.009 + 0.7) + 0.06 * (P.y / H);
  var col = base * (sum * 0.55 + vec3f(grad) * max(0.4 + 0.6 * N.z + 0.5 * N.y, 0.2));
  col *= 1.0 + streak * 0.17;
  // mitre joint
  let m = abs(o.x - o.y);
  if (o.x > 0.0 && o.y > 0.0) { col *= 1.0 - 0.45 * (1.0 - smoothstep(0.0, max(px * 1.2, 0.18), m)); }
  return col;
}
fn tankWall(P: vec3f, N: vec3f) -> vec3f {
  // satin walls lit by the glowing panel behind: bright near z=0, falling off towards the glass
  let t = clamp(P.z / (DEPTH + 3.0), 0.0, 1.0);
  var c = mix(vec3f(0.56, 0.54, 0.50), vec3f(0.17, 0.165, 0.155), pow(t, 0.7));
  if (N.y > 0.5) { c *= 1.05; } else if (N.y < -0.5) { c *= 0.74; } else { c *= 0.86; }
  c *= 0.82 + 0.18 * smoothstep(0.0, 1.2, P.z);
  let near = smoothstep(0.0, 4.0, hb1(P.xy * 0.985));
  c *= 1.0 - 0.45 * near;
  // the floor under fluid resting on it is dark: its rounded foot stands clear of the floor only by a sliver
  if (N.y > 0.5 && P.z < DEPTH) { c *= 1.0 - 0.6 * smoothstep(P.z - 0.5, P.z + 2.5, hs(vec2f(P.x, P.y + 2.0))); }
  return c;
}
fn backdrop(ro: vec3f, rd: vec3f) -> vec3f {
  let ytab = -(H * 0.5 + 11.5);
  let zwall = -120.0;
  var t = 1e9; var table = false;
  if (rd.z < -1e-4) { t = (zwall - ro.z) / rd.z; }
  if (rd.y < -1e-4) { let tt = (ytab - ro.y) / rd.y; if (tt > 0.0 && tt < t) { t = tt; table = true; } }
  if (t > 1e8) { return env(rd, 0.6); }
  let P = ro + rd * t;
  let hw = W * 0.5 + 11.5;
  var c: vec3f;
  if (table) {
    c = vec3f(0.36, 0.34, 0.315);
    // contact shadow and soft ambient shadow of the box (footprint x:[-hw,hw], z:[-34,14])
    let q = vec2f(max(abs(P.x) - hw, 0.0), max(max(P.z - 14.0, -34.0 - P.z), 0.0));
    let d = length(q);
    c *= 1.0 - 0.72 * exp(-d / 3.0) - 0.22 * exp(-d / 28.0);
    // glow spilling from the panel onto the table
    c += vec3f(0.05, 0.045, 0.035) * exp(-max(P.z - 14.0, 0.0) / 40.0) * exp(-max(abs(P.x) - W * 0.5, 0.0) / 30.0) * step(14.0, P.z);
    c *= 1.0 - 0.25 * smoothstep(100.0, 600.0, length(vec2f(P.x, P.z)));
    let wallBlend = smoothstep(zwall + 90.0, zwall, P.z);
    c = mix(c, vec3f(0.30, 0.285, 0.265), wallBlend);
  } else {
    let yy = P.y - ytab;
    c = mix(vec3f(0.30, 0.285, 0.265), vec3f(0.19, 0.182, 0.175), smoothstep(0.0, 320.0, yy));
    // shadow of the unit on the wall, light from above
    let q = vec2f(max(abs(P.x) - hw + 10.0, 0.0), max(P.y - (H * 0.5 - 25.0), 0.0));
    c *= 1.0 - 0.45 * exp(-length(q) / 38.0);
    c *= 1.0 + 0.18 * exp(-dot(P.xy - vec2f(-90.0, 190.0), P.xy - vec2f(-90.0, 190.0)) / 60000.0);
  }
  c *= 1.0 - 0.3 * smoothstep(150.0, 700.0, abs(P.x));
  return c;
}

fn throughGlass(col: vec3f, ro: vec3f, rd: vec3f) -> vec3f {
  if (rd.z > -1e-3) { return col; }
  let t = (GLASS_Z - ro.z) / rd.z;
  let p = ro.xy + rd.xy * t;
  if (t < 0.0 || abs(p.x) > W * 0.5 || abs(p.y) > H * 0.5) { return col; }
  let edge = min(W * 0.5 - abs(p.x), H * 0.5 - abs(p.y));
  var c = col * mix(vec3f(0.80, 0.93, 0.86), vec3f(0.992, 0.998, 0.994), smoothstep(0.0, 2.6, edge));
  c += vec3f(0.05, 0.09, 0.07) * exp(-edge / 0.45) * 0.6;
  let R = vec3f(rd.x, rd.y, -rd.z);
  let F = fresnel(-rd.z, 0.04);
  // faint reflections: a softbox upper left, a narrow strip right
  var refl = 0.55 * panelLight(R, vec3f(-0.36, 0.20, 0.90), vec2f(0.17, 0.11), 0.05);
  refl *= 0.45 + 0.55 * smoothstep(-40.0, 70.0, p.y);
  refl += 0.22 * panelLight(R, vec3f(0.34, 0.02, 0.93), vec2f(0.018, 0.5), 0.03);
  refl += 0.25 * smoothstep(0.0, 0.6, R.y);
  c += vec3f(0.95, 0.97, 1.0) * (refl * 0.09 + F * 0.05);
  return c;
}

@fragment fn fs(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let px = vec2i(fc.xy);
  let ndc = vec2f(fc.x * u.res.z * 2.0 - 1.0, 1.0 - fc.y * u.res.w * 2.0) - u.sub.yz;   // (less the sub-pixel jitter)
  let dir = u.fwd.xyz + u.right.xyz * ndc.x + u.up.xyz * ndc.y;    // fwd component = 1, so t = view depth
  let rd = normalize(dir); let ro = u.eye.xyz; let V = -rd;

  var fg: array<vec2f, 4>; var nf = 0;
  var fn_ = vec3f(0.0); var fd = 0.0; var nfr = 0; var nbg = 0;
  for (var s = 0; s < 4; s++) {
    let g = textureLoad(gbuf, px, s);
    if (g.x >= 0.0) { fg[nf] = vec2f(g.x + g.y, g.z + g.w); nf++; }
    else if (g.x < -1.5) {
      fn_ += g.yzw; nfr++;
      let d = textureLoad(gdepth, px, s);
      fd += u.opt.z * u.opt.w / (u.opt.w - d * (u.opt.w - u.opt.z));
    } else { nbg++; }
  }
  // Edges are resolved between bright and dark in linear light, then tone mapped: weighting each surface by
  // 1 / (1 + its brightness) keeps a highlight from swallowing its whole pixel, so the steps along it come out even.
  var col = vec3f(0.0); var wsum = 0.0;

  if (nbg > 0) {
    var c: vec3f; var inside = false;
    let t = -ro.z / rd.z;
    if (rd.z < 0.0) {
      let p = ro.xy + rd.xy * t;
      if (abs(p.x) <= W * 0.5 + 0.6 && abs(p.y) <= H * 0.5 + 0.6) {
        inside = true;
        if (u.opt.x < 0.99) { c = panelShadowed(p); } else { c = panelLum(p) * 0.6; }
        if (u.opt.x > 0.001) {
          let behind = magnets(ro, rd) + panelLum(p) * 0.012;
          c = mix(c, behind * mix(1.0, smoothstep(0.0, 2.0, hb1(p)) * -0.25 + 1.0, 0.5), u.opt.x * 0.97);
        }
        if (u.fa.x > 0.0) {
          let o = textureSampleLevel(fieldTex, lin, vec2f(p.x / W + 0.5, 0.5 - p.y / H), 0.0);
          c = c * (1.0 - o.a) + o.rgb;
        }
        c = throughGlass(c, ro, rd);
      }
    }
    if (!inside) { c = backdrop(ro, rd); }
    let k = f32(nbg) / (1.0 + max(c.x, max(c.y, c.z)));
    col += c * k; wsum += k;
  }

  if (nfr > 0) {
    let N = normalize(fn_ + vec3f(0.0, 0.0, 1e-4));
    let t = fd / f32(nfr);
    let P = ro + dir * t;
    let o = max(abs(P.x) - W * 0.5, abs(P.y) - H * 0.5);
    var c: vec3f;
    if (P.z < DEPTH + 3.2 && (o < 0.08 || dot(N.xy, P.xy / vec2f(W, H)) < -0.02)) {
      c = tankWall(P, N);
      if (P.z < GLASS_Z) { c = throughGlass(c, ro, rd); }
    } else {
      let pxmm = t * 2.0 * length(u.up.xyz) * u.res.w;
      c = aluminium(P, N, V, pxmm);
      c *= 1.0 - 0.35 * exp(-(P.y + H * 0.5 + 11.5) / 2.5);
    }
    let k = f32(nfr) / (1.0 + max(c.x, max(c.y, c.z)));
    col += c * k; wsum += k;
  }

  if (nf > 0) {
    // group samples by surface parameter: one shade inside a surface, two across a self-silhouette
    var far = 0; var best = 0.0;
    for (var s = 1; s < nf; s++) { let d = distance(fg[s], fg[0]); if (d > best) { best = d; far = s; } }
    var c: vec3f;
    if (best > 3.0 && u.opt.y > 0.5) {
      var a = vec2f(0.0); var na = 0.0; var b = vec2f(0.0); var nb = 0.0;
      for (var s = 0; s < nf; s++) {
        if (distance(fg[s], fg[0]) <= distance(fg[s], fg[far])) { a += fg[s]; na += 1.0; } else { b += fg[s]; nb += 1.0; }
      }
      c = (shadeFluid(a / na, V) * na + shadeFluid(b / nb, V) * nb) / f32(nf);
    } else {
      var a = vec2f(0.0);
      for (var s = 0; s < nf; s++) { a += fg[s]; }
      c = shadeFluid(a / f32(nf), V);
    }
    c = throughGlass(c, ro, rd);
    let k = f32(nf) / (1.0 + max(c.x, max(c.y, c.z)));
    col += c * k; wsum += k;
  }
  return vec4f(col / max(wsum, 1e-4), 1.0);
}
`;

// ---- bloom and tone mapping ----
export const FIELD_PX = 5;
export const fieldWGSL = COMMON + /* wgsl */`
// The applied field the solver computed (coils and hand magnet), drawn on the back panel. Taken 3 mm above the back glass
// (between its samples at 2 and 4 mm), about where the surface of held fluid stands: |H| as colour, short strokes along the
// in-plane part, and a line round the places where that surface breaks into spikes.
// Drawn into a texture of its own, FIELD_PX texels per mm, and only when the field or a parameter of the criterion changes:
// the panel then costs one more texture read per pixel.
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> field: array<vec4f>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0); }
@fragment fn fs(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  return fieldOverlay(vec2f(fc.x / ${FIELD_PX}.0 - W * 0.5, H * 0.5 - fc.y / ${FIELD_PX}.0), ${(1 / FIELD_PX).toFixed(4)});
}
// acc: premultiplied colour and coverage; lays colour x with weight k on top
fn lay(acc: vec4f, x: vec3f, k: f32) -> vec4f { return acc * (1.0 - k) + vec4f(x, 1.0) * k; }
fn weights(f: f32) -> vec4f {
  let f2 = f * f; let f3 = f2 * f;
  return vec4f(1.0 - 3.0 * f + 3.0 * f2 - f3, 4.0 - 6.0 * f2 + 3.0 * f3, 1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3, f3) / 6.0;
}
fn dweights(f: f32) -> vec4f {
  let f2 = f * f;
  return vec4f(-1.0 + 2.0 * f - f2, -4.0 * f + 3.0 * f2, 1.0 + 2.0 * f - 3.0 * f2, f2) * 0.5;
}
const FCELL = ${(COARSE * DX).toFixed(4)}; const FNX = ${CNX}; const FNY = ${CNY};
const HFULL = 40000.0;               // A/m at the dark end of the scale (legend: 40 kA/m)
const DZ = ${((ZS[2] - ZS[1]) / 1000).toFixed(4)};                  // m between the two sample heights
fn node(x: i32, y: i32, k: i32) -> vec4f { return field[(clamp(y, 0, FNY - 1) * FNX + clamp(x, 0, FNX - 1)) * 4 + k]; }
fn fieldGrid(p: vec2f) -> vec2f { return vec2f(p.x + W * 0.5, H * 0.5 - p.y) / FCELL - 0.5; }
fn langevinM(h: f32) -> f32 { let x = u.fa.y * h; if (x < 0.1) { return u.fa.z * x / 3.0; } return u.fa.z * (1.0 / tanh(min(x, 20.0)) - 1.0 / x); }
// Rosensweig's criterion with the forces of this place, q = (Hz at 2 and 4 mm, |H| at 2 and 4 mm). The instability is driven
// by the magnetisation normal to the surface (a field along the glass only steadies it), and what holds the surface down is
// gravity's scale and the pull of the field gradient towards the glass: M_n^2 > (2/mu0)(1 + 1/muR) sqrt(G sigma). (G = drho g, which alone gives the
// Mc of the settings panel, plus that pull.) Returns M_n - Mc, > 0 where unstable.
fn onset(q: vec4f) -> f32 {
  let h = 0.5 * (q.z + q.w);
  let M = langevinM(h);
  let Mn = M * min(0.5 * abs(q.x + q.y) / max(h, 1.0), 1.0);
  let G = u.fb.y + 1.2566e-6 * M * max(q.z - q.w, 0.0) / DZ;
  return Mn - sqrt(u.fa.w * sqrt(G * u.fb.x));
}
fn ramp(t: f32) -> vec3f {           // perceptually ordered, light to dark
  let a = vec3f(0.92, 0.80, 0.42); let b = vec3f(0.27, 0.58, 0.42); let c = vec3f(0.05, 0.23, 0.46); let d = vec3f(0.045, 0.015, 0.17);
  if (t < 0.333) { return mix(a, b, t * 3.0); }
  if (t < 0.667) { return mix(b, c, t * 3.0 - 1.0); }
  return mix(c, d, t * 3.0 - 2.0);
}
fn lineAt(d: f32, half: f32, px: f32) -> f32 { return clamp((half - abs(d)) / px + 0.5, 0.0, 1.0); }
fn fieldOverlay(p: vec2f, px: f32) -> vec4f {
  let g = fieldGrid(p); let i = vec2i(floor(g)); let f = g - floor(g);
  // nothing to draw far from any magnet that is on (saves most of the cost there)
  if (max(max(node(i.x, i.y, 1).w, node(i.x + 1, i.y, 1).w), max(node(i.x, i.y + 1, 1).w, node(i.x + 1, i.y + 1, 1).w)) < 500.0) { return vec4f(0.0); }
  let wx = weights(f.x); let wy = weights(f.y); let dx = dweights(f.x); let dy = dweights(f.y);
  var v = vec4f(0.0); var vx = vec4f(0.0); var vy = vec4f(0.0);     // q of onset() and its derivatives
  for (var b = 0; b < 4; b++) {
    var row = vec4f(0.0); var drow = vec4f(0.0);
    for (var a = 0; a < 4; a++) {
      let n1 = node(i.x + a - 1, i.y + b - 1, 1); let n2 = node(i.x + a - 1, i.y + b - 1, 2);
      let s = vec4f(n1.z, n2.z, n1.w, n2.w);
      row += wx[a] * s; drow += dx[a] * s;
    }
    v += wy[b] * row; vx += wy[b] * drow; vy += dy[b] * row;
  }
  vx /= FCELL; vy /= -FCELL;
  let amt = u.fa.x;
  let h = 0.5 * (v.z + v.w);
  let t = clamp(h / HFULL, 0.0, 1.0);
  var c = lay(vec4f(0.0), ramp(t), min(amt, 1.0) * 0.92 * smoothstep(0.015, 0.14, t));
  // direction: a fixed lattice of strokes along the in-plane component (a dot where the field stands square to the glass)
  let S = ${(4.2 * Math.max(0.75, Math.min(1, SCALE))).toFixed(3)};
  let q = (floor(p / S) + 0.5) * S;
  let gq = fieldGrid(q); let iq = vec2i(floor(gq)); let fq = gq - floor(gq);
  let hq = mix(mix(node(iq.x, iq.y, 1), node(iq.x + 1, iq.y, 1), fq.x), mix(node(iq.x, iq.y + 1, 1), node(iq.x + 1, iq.y + 1, 1), fq.x), fq.y);
  let dir = hq.xy / max(length(hq.xy), 1.0);
  let flat_ = min(length(hq.xy) / max(hq.w, 1.0), 1.0);
  let r = p - q;
  let along = clamp(dot(r, dir), -0.4 * S * flat_, 0.4 * S * flat_);
  let ink = lineAt(length(r - dir * along), max(0.13, 0.55 * px), px) * smoothstep(1000.0, 4000.0, hq.w);
  c = lay(c, mix(vec3f(0.035, 0.04, 0.05), vec3f(0.85, 0.87, 0.9), smoothstep(0.42, 0.62, hq.w / HFULL)), ink * min(amt, 1.0) * 0.75);
  // round where M_n passes the critical value: the line's slope comes from the field's derivatives
  let e = 0.2;                      // mm
  let F = onset(v);
  let slope = vec2f(onset(v + e * vx) - F, onset(v + e * vy) - F) / e;
  let d = F / max(length(slope), 1.0);
  let w = max(0.32, 0.9 * px);
  let show = smoothstep(800.0, 2000.0, h) * min(amt * 1.5, 1.0);
  c = lay(c, vec3f(1.3), lineAt(d, w + max(0.3, 0.9 * px), px) * show);
  return lay(c, vec3f(0.55, 0.012, 0.02), lineAt(d, w, px) * show);
}
`;

export const postWGSL = /* wgsl */`
struct P { a: vec4f }    // x bloom strength, z encode sRGB
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var bloom: texture_2d<f32>;
@group(0) @binding(3) var<uniform> pu: P;
struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> V {
  var o: V;
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0); o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}
fn tap(uv: vec2f) -> vec3f { return textureSampleLevel(src, smp, uv, 0.0).rgb; }
@fragment fn down(v: V) -> @location(0) vec4f {
  let t = 1.0 / vec2f(textureDimensions(src));
  var c = tap(v.uv) * 0.5;
  c += (tap(v.uv + t * vec2f(1, 1)) + tap(v.uv + t * vec2f(-1, 1)) + tap(v.uv + t * vec2f(1, -1)) + tap(v.uv + t * vec2f(-1, -1))) * 0.125;
  return vec4f(c, 1.0);
}
@fragment fn up(v: V) -> @location(0) vec4f {
  let t = 1.0 / vec2f(textureDimensions(src));
  var c = tap(v.uv) * 4.0;
  c += (tap(v.uv + t * vec2f(1, 0)) + tap(v.uv - t * vec2f(1, 0)) + tap(v.uv + t * vec2f(0, 1)) + tap(v.uv - t * vec2f(0, 1))) * 2.0;
  c += tap(v.uv + t) + tap(v.uv - t) + tap(v.uv + t * vec2f(1, -1)) + tap(v.uv - t * vec2f(1, -1));
  return vec4f(c / 16.0, 1.0);
}
fn aces(x: vec3f) -> vec3f {   // Hill fit of ACES RRT+ODT
  let i = mat3x3f(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
  let o = mat3x3f(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
  let v = i * x;
  let a = v * (v + 0.0245786) - 0.000090537;
  let b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return clamp(o * (a / b), vec3f(0.0), vec3f(1.0));
}
@fragment fn final_(v: V) -> @location(0) vec4f {
  var c = textureSampleLevel(src, smp, v.uv, 0.0).rgb;
  c += textureSampleLevel(bloom, smp, v.uv, 0.0).rgb * pu.a.x;
  c /= 1.0 + pu.a.x * 0.9;
  let d = v.uv - 0.5;
  c *= 1.0 - 0.28 * smoothstep(0.15, 0.62, dot(d, d));
  c = aces(c * 1.22);
  if (pu.a.z > 0.5) { c = select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308)); }
  return vec4f(c, 1.0);
}
`;

// ---- the kept picture to the canvas: enlarged if it was rendered smaller, then dithered ----
export const presentWGSL = /* wgsl */`
struct P { a: vec4f }    // x time, y enlarging, zw 1 / canvas size
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var<uniform> pu: P;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 0.0, 1.0);
}
fn tap(uv: vec2f) -> vec3f { return textureSampleLevel(src, smp, uv, 0.0).rgb; }
// Catmull-Rom in five bilinear taps (the four corner ones, of little weight, are left out). Sharper than the browser's
// bilinear stretch, which turns edges into soft stairs.
fn catmull(uv: vec2f) -> vec3f {
  let size = vec2f(textureDimensions(src));
  let p = uv * size; let c = floor(p - 0.5) + 0.5; let f = p - c;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f)); let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f)); let w3 = f * f * (-0.5 + 0.5 * f);
  let w12 = w1 + w2;
  let t0 = (c - 1.0) / size; let t3 = (c + 2.0) / size; let t12 = (c + w2 / w12) / size;
  var sum = tap(vec2f(t12.x, t0.y)) * (w12.x * w0.y) + tap(vec2f(t0.x, t12.y)) * (w0.x * w12.y) + tap(t12) * (w12.x * w12.y)
    + tap(vec2f(t3.x, t12.y)) * (w3.x * w12.y) + tap(vec2f(t12.x, t3.y)) * (w12.x * w3.y);
  let n = w12.x * (w0.y + w3.y) + w12.y * (w0.x + w3.x) + w12.x * w12.y;
  return clamp(sum / n, vec3f(0.0), vec3f(1.0));
}
fn hash(p: vec2f) -> f32 { var q = fract(vec3f(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  var c: vec3f;
  if (pu.a.y > 0.5) {
    c = catmull(pos.xy * pu.a.zw);
  } else { c = textureLoad(src, vec2i(pos.xy), 0).rgb; }
  let n = hash(pos.xy + fract(pu.a.x) * 371.0) - hash(pos.yx * 1.37 + fract(pu.a.x * 1.3) * 113.0);   // triangular
  c += n * (1.3 / 255.0);
  return vec4f(c, 1.0);
}
`;
