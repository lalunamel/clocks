// WGSL for the ferrofluid renderer. No procedural fluid detail here: fluid geometry comes only from the state texture.
import { NX, NY, DX, W, H, DEPTH, COLS, ROWS, PITCH } from '../config.js';

export const H0 = 0.35;                 // mm: below this there is no visible fluid (precursor film)
export const GLASS_Z = DEPTH + 1.5;     // front glass reflection plane

const COMMON = /* wgsl */`
const NX = ${NX}.0; const NY = ${NY}.0; const DX = ${DX};
const W = ${W}; const H = ${H}; const DEPTH = ${DEPTH}.0;
const H0 = ${H0}; const GLASS_Z = ${GLASS_Z};
struct U {
  viewProj: mat4x4f,
  eye: vec4f,      // xyz eye, w time
  right: vec4f,    // xyz * tan(fov/2) * aspect
  up: vec4f,       // xyz * tan(fov/2)
  fwd: vec4f,
  res: vec4f,      // w, h, 1/w, 1/h
  opt: vec4f,      // xray, quality, near, far
}
`;

// ---- state -> geometry textures (offset vector O = h'*(tx,ty,1) and its world-space derivatives) ----
export const prepWGSL = COMMON + /* wgsl */`
@group(0) @binding(0) var state: texture_2d<f32>;
@group(0) @binding(1) var outO: texture_storage_2d<rgba16float, write>;
@group(0) @binding(2) var outDx: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var outDy: texture_storage_2d<rgba16float, write>;

// rounded meniscus: the rendered surface meets the glass steeply, like a non-wetting drop
fn offs(p: vec2i) -> vec4f {
  let s = textureLoad(state, clamp(p, vec2i(0), vec2i(${NX - 1}, ${NY - 1})), 0);
  var h = s.r; var t = s.gb;
  if (!(h >= 0.0 && h < 40.0)) { h = 0.0; }
  if (!(dot(t, t) < 16.0)) { t = vec2f(0.0); }
  let e = max(h * h - H0 * H0, 0.0);
  let hr = e / sqrt(e + 0.3);          // finite slope: no sawtooth on the grid
  return vec4f(hr * t, hr, h);
}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let p = vec2i(id.xy);
  if (p.x >= ${NX} || p.y >= ${NY}) { return; }
  let c = offs(p);
  let e = offs(p + vec2i(1, 0)); let w = offs(p - vec2i(1, 0));
  let s = offs(p + vec2i(0, 1)); let n = offs(p - vec2i(0, 1));
  let ne = offs(p + vec2i(1, -1)); let nw = offs(p + vec2i(-1, -1));
  let se = offs(p + vec2i(1, 1)); let sw = offs(p + vec2i(-1, 1));
  // isotropic (Scharr-like) gradient; texel y runs downwards, world y upwards
  var dx = ((e.xyz - w.xyz) * 10.0 + (ne.xyz - nw.xyz + se.xyz - sw.xyz) * 3.0) / (32.0 * DX);
  var dy = ((n.xyz - s.xyz) * 10.0 + (ne.xyz - se.xyz + nw.xyz - sw.xyz) * 3.0) / (32.0 * DX);
  dx = clamp(dx, vec3f(-6.0), vec3f(6.0)); dy = clamp(dy, vec3f(-6.0), vec3f(6.0));
  textureStore(outO, p, c);
  textureStore(outDx, p, vec4f(dx, 0.0));
  textureStore(outDy, p, vec4f(dy, 0.0));
}
`;

// ---- geometry: fluid mesh (G-buffer + top-down height map) and frame mesh ----
export const geomWGSL = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var texO: texture_2d<f32>;

struct V { @builtin(position) pos: vec4f, @location(0) g: vec2f, @location(1) h: f32 }

fn vert(vi: u32) -> vec4f {          // xyz world, w raw h
  let i = i32(vi % ${NX}u); let j = i32(vi / ${NX}u);
  let p = vec2i(i, j);
  // 3x3 B-spline filter, identical to cubic B-spline evaluation at the texel centre
  var o = vec4f(0.0);
  for (var b = -1; b <= 1; b++) { for (var a = -1; a <= 1; a++) {
    let wt = select(1.0, 4.0, a == 0) * select(1.0, 4.0, b == 0) / 36.0;
    o += wt * textureLoad(texO, clamp(p + vec2i(a, b), vec2i(0), vec2i(${NX - 1}, ${NY - 1})), 0);
  } }
  var x = (f32(i) + 0.5 - NX * 0.5) * DX; var y = (NY * 0.5 - (f32(j) + 0.5)) * DX;
  if (i == 0) { x = -W * 0.5; } if (i == ${NX - 1}) { x = W * 0.5; }
  if (j == 0) { y = H * 0.5; } if (j == ${NY - 1}) { y = -H * 0.5; }
  var q = vec3f(x, y, 0.0) + o.xyz;
  q.x = clamp(q.x, -W * 0.5, W * 0.5); q.y = clamp(q.y, -H * 0.5, H * 0.5); q.z = min(q.z, DEPTH);
  return vec4f(q, o.w);
}
fn gcoord(vi: u32) -> vec2f { return vec2f(f32(vi % ${NX}u) + 0.5, f32(vi / ${NX}u) + 0.5); }

@vertex fn vs(@builtin(vertex_index) vi: u32) -> V {
  let q = vert(vi);
  var o: V; o.pos = u.viewProj * vec4f(q.xyz, 1.0); o.g = gcoord(vi); o.h = q.w;
  return o;
}
struct FO { @location(0) g: vec4f, @builtin(sample_mask) mask: u32 }
@fragment fn fs(v: V) -> FO {
  let fw = max(fwidth(v.h), 0.004);
  let cov = clamp((v.h - H0 - 0.015) / fw + 0.5, 0.0, 1.0);
  let n = u32(round(cov * 4.0));
  if (n == 0u) { discard; }
  var o: FO;
  o.g = vec4f(floor(v.g.x), fract(v.g.x), floor(v.g.y), fract(v.g.y));
  var m = array<u32, 5>(0u, 1u, 9u, 11u, 15u);
  o.mask = m[n];
  return o;
}

// top-down orthographic height of the displaced surface (max blend)
@vertex fn vsTop(@builtin(vertex_index) vi: u32) -> V {
  let q = vert(vi);
  var o: V; o.pos = vec4f(q.x / (W * 0.5), q.y / (H * 0.5), 0.5, 1.0); o.g = gcoord(vi); o.h = q.w;
  o.g.x = q.z;
  return o;
}
@fragment fn fsTop(v: V) -> @location(0) vec4f {
  if (v.h < H0 + 0.02) { discard; }
  return vec4f(v.g.x, 0.0, 0.0, 1.0);
}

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
export const shadeWGSL = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var gbuf: texture_multisampled_2d<f32>;
@group(0) @binding(2) var gdepth: texture_depth_multisampled_2d;
@group(0) @binding(3) var texO: texture_2d<f32>;
@group(0) @binding(4) var texDx: texture_2d<f32>;
@group(0) @binding(5) var texDy: texture_2d<f32>;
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
  let contact = smoothstep(0.0, 2.6, hb1(p));
  let near = smoothstep(0.0, 3.5, hb1(p + vec2f(-0.6, 1.4)));
  let cast_ = smoothstep(0.0, 3.6, hb2(p + vec2f(-1.6, 3.6)));
  let wide = smoothstep(0.0, 2.5, hb2(p));
  let occ = (1.0 - 0.45 * contact) * (1.0 - 0.28 * near) * (1.0 - 0.48 * cast_) * (1.0 - 0.18 * wide);
  return panelLum(p) * pow(vec3f(occ), vec3f(0.96, 1.0, 1.06));
}

fn fresnel(c: f32, f0: f32) -> f32 { let m = 1.0 - clamp(c, 0.0, 1.0); let m2 = m * m; return f0 + (1.0 - f0) * m2 * m2 * m; }

// reflected ray inside the tank: other spikes, the white panel, else out through the glass into the studio
fn traceEnv(P: vec3f, R: vec3f, N: vec3f) -> vec3f {
  let q = u.opt.y;
  let steps = select(select(16, 11, q < 1.5), 7, q < 0.5);
  let grow = select(select(1.27, 1.42, q < 1.5), 1.75, q < 0.5);
  var t = 0.45; var hit = 0.0; var hq = vec3f(0.0);
  let O = P + N * 0.18;
  for (var i = 0; i < steps; i++) {
    let Q = O + R * t;
    if (Q.z <= 0.0 || Q.z > DEPTH) { break; }
    let d = hz(Q.xy) - Q.z;
    let a = clamp(d / (0.12 + t * 0.10), 0.0, 1.0);
    if (a > hit) { hit = a; hq = Q; }
    if (hit >= 1.0) { break; }
    t = t * grow + 0.05;
  }
  var far: vec3f;
  let out_ = env(R, 0.06);
  if (R.z < 0.0) {
    let tp = O.z / max(-R.z, 1e-3);
    let pp = O.xy + R.xy * tp;
    let inside = box(pp.x, W * 0.5, 1.0) * box(pp.y, H * 0.5, 1.0);
    let pc = panelShadowed(pp) * 0.85;
    let side = vec3f(0.30, 0.29, 0.27);
    far = mix(side, pc, inside);
    far = mix(out_, far, smoothstep(0.0, 0.14, -R.z));
  } else { far = out_; }
  if (hit > 0.0) {
    // neighbouring fluid: black with a weak second bounce off its own surface
    let e = 0.6;
    let gx = hz(hq.xy + vec2f(e, 0.0)) - hz(hq.xy - vec2f(e, 0.0));
    let gy = hz(hq.xy + vec2f(0.0, e)) - hz(hq.xy - vec2f(0.0, e));
    let n2 = normalize(vec3f(-gx, -gy, 2.0 * e));
    let R2 = reflect(R, n2);
    let c2 = env(R2, 0.15) * fresnel(dot(n2, -R), 0.03) + vec3f(0.004, 0.0035, 0.003);
    far = mix(far, c2, hit);
  }
  return far;
}

fn shadeFluid(g: vec2f, V: vec3f) -> vec3f {
  let O = bspl(texO, g);
  let Dx = bspl(texDx, g).xyz; let Dy = bspl(texDy, g).xyz;
  let xy = vec2f((g.x - NX * 0.5) * DX, (NY * 0.5 - g.y) * DX);
  let P = vec3f(xy, 0.0) + O.xyz;
  var N = cross(vec3f(1.0, 0.0, 0.0) + Dx, vec3f(0.0, 1.0, 0.0) + Dy);
  N = normalize(N + vec3f(0.0, 0.0, 1e-4));
  let ndv = dot(N, V);
  if (ndv < 0.04) { N = normalize(N + V * (0.04 - ndv)); }   // folded / grazing: keep a valid reflection
  let NV = max(dot(N, V), 0.04);
  let R = reflect(-V, N);
  let h = max(O.w, H0);

  // ambient occlusion between spikes
  let q = P + N * 1.6;
  let occ1 = clamp((hb1(q.xy) - q.z + 0.5) / 2.4, 0.0, 1.0);
  let q2 = P + N * 4.0;
  let occ2 = clamp((hb2(q2.xy) - q2.z + 0.5) / 4.0, 0.0, 1.0);
  let ao = (1.0 - 0.75 * occ1) * (1.0 - 0.5 * occ2);

  let F = min(fresnel(NV, 0.032), 0.55);
  var spec = traceEnv(P, R, N) * F * mix(1.0, ao, 0.45);
  // broad oily lobe
  spec += env(normalize(mix(R, N, 0.25)), 0.45) * F * 0.08 * ao;

  // body: nearly black, a whisper of brown from bounce light
  var col = vec3f(0.0042, 0.0032, 0.0028) * (0.4 + 0.6 * ao) + spec;

  // thin films transmit the backlight as dark amber
  let thick = max(h - 0.15, 0.0) / max(N.z, 0.5);
  let T = exp(-thick * vec3f(4.5, 7.5, 11.0));
  col += panelShadowed(xy) * T * 0.4 * (1.0 - F);
  return col;
}

// ---------- electromagnets behind the panel ----------
// capped cylinder along z (caps at z0<z1); front face and side only, updates the nearest hit
fn cyl(ro: vec3f, rd: vec3f, c: vec2f, r: f32, z0: f32, z1: f32, mat: f32, best: ptr<function, vec4f>, bm: ptr<function, f32>) {
  let o = ro.xy - c;
  let tc = (z1 - ro.z) / rd.z;
  let q = o + rd.xy * tc;
  if (dot(q, q) <= r * r) {
    if (tc > 0.0 && tc < (*best).x) { *best = vec4f(tc, 0.0, 0.0, 1.0); *bm = mat; }
    return;
  }
  let A = dot(rd.xy, rd.xy); let B = dot(o, rd.xy); let D = B * B - A * (dot(o, o) - r * r);
  if (D <= 0.0 || A < 1e-7) { return; }
  let t = (-B - sqrt(D)) / A;
  let z = ro.z + rd.z * t;
  if (t > 0.0 && t < (*best).x && z >= z0 && z <= z1) { *best = vec4f(t, (o + rd.xy * t) / r, 0.0); *bm = mat; }
}
fn curAt(p: vec2f) -> f32 {
  let gx = i32(clamp(round(p.x / ${PITCH}.0 + ${(COLS - 1) / 2}.0), 0.0, ${COLS - 1}.0));
  let gy = i32(clamp(round(p.y / ${PITCH}.0 + ${(ROWS - 1) / 2}.0), 0.0, ${ROWS - 1}.0));
  return currents[(${ROWS - 1} - gy) * ${COLS} + gx];
}
fn magnets(ro: vec3f, rd: vec3f) -> vec3f {
  var best = vec4f((-23.0 - ro.z) / rd.z, 0.0, 0.0, 1.0); var mat = 2.0;
  var prev = vec2f(-100.0);
  for (var k = 0; k < 3; k++) {       // coils under the ray at three depths (orbit angle is limited)
    let zs = -5.0 - 8.0 * f32(k);
    let q = ro.xy + rd.xy * ((zs - ro.z) / rd.z);
    let id = clamp(round(q / 14.0 + vec2f(9.0, 4.0)), vec2f(0.0), vec2f(18.0, 8.0));
    if (all(id == prev)) { continue; }
    prev = id;
    let c = (id - vec2f(9.0, 4.0)) * 14.0;
    cyl(ro, rd, c, 5.8, -21.0, -4.5, 0.0, &best, &mat);
    cyl(ro, rd, c, 2.7, -21.0, -2.4, 1.0, &best, &mat);
  }
  let p = ro + rd * best.x;
  let n = best.yzw;
  let m = vec2f(0.0, mat);
  let cur = curAt(p.xy);
  let R = reflect(rd, n);
  let cx = (fract(p.x / ${PITCH}.0 + 0.5) - 0.5) * ${PITCH}.0;
  let cy = (fract(p.y / ${PITCH}.0 + 0.5) - 0.5) * ${PITCH}.0;
  let r = length(vec2f(cx, cy));
  let diff = 0.25 + 0.75 * max(dot(n, normalize(vec3f(-0.3, 0.6, 0.75))), 0.0);
  let hot = vec3f(1.0, 0.33, 0.06);
  var col: vec3f;
  if (m.y < 0.5) {
    // copper turns: rings on the end face, layers along the side
    let s = select(p.z, r, n.z > 0.6);
    let fw = length(p - ro) * length(u.up.xyz) * 2.0 * u.res.w;
    let turns = mix(0.5 + 0.5 * cos(s * 7.5), 0.5, clamp(fw * 3.5 - 0.35, 0.0, 1.0));
    let cu = vec3f(0.92, 0.45, 0.22);
    col = cu * (0.10 + 0.22 * diff) * (0.55 + 0.6 * turns) + env(R, 0.2) * cu * 0.22 * (0.4 + turns);
    col += hot * cur * cur * (0.7 + 0.9 * turns) * 1.25;
    if (n.z > 0.6) {   // black bobbin flange round the winding
      col = mix(col, vec3f(0.012) + env(R, 0.15) * 0.05 + hot * cur * cur * 0.08, smoothstep(4.95, 5.15, r));
      col *= 0.55 + 0.45 * smoothstep(2.7, 3.5, r);
    }
  } else if (m.y < 1.5) {
    // turned iron pole face
    col = vec3f(0.07, 0.074, 0.082) * diff + env(reflect(rd, normalize(n + vec3f(cx, cy, 0.0) * 0.16)), 0.2) * 0.22;
    col *= 0.9 + 0.1 * cos(r * 9.0);
    col *= 1.0 - 0.8 * (1.0 - smoothstep(0.45, 0.75, r)) * step(0.6, n.z);
    col += hot * cur * 0.08;
  } else {
    col = vec3f(0.016, 0.03, 0.028) + env(R, 0.4) * 0.03;
    let q = clamp(1.0 - (r - 5.6) / 1.4, 0.0, 1.0); let near = q * q;
    col += hot * cur * cur * 0.6 * near;
    col *= 0.55 + 0.45 * smoothstep(5.6, 7.5, r);
  }
  return col;
}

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
  var streak = (vnoise(vec2f(s.x * 0.06, s.y * 7.0)) - 0.5) * clamp(1.4 - px * 2.2, 0.15, 1.0);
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
  let ndc = vec2f(fc.x * u.res.z * 2.0 - 1.0, 1.0 - fc.y * u.res.w * 2.0);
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
  var col = vec3f(0.0);

  if (nbg > 0) {
    var c: vec3f; var inside = false;
    let t = -ro.z / rd.z;
    if (rd.z < 0.0) {
      let p = ro.xy + rd.xy * t;
      if (abs(p.x) <= W * 0.5 + 0.6 && abs(p.y) <= H * 0.5 + 0.6) {
        inside = true;
        c = panelShadowed(p);
        if (u.opt.x > 0.001) {
          let behind = magnets(ro, rd) + panelLum(p) * 0.012;
          c = mix(c, behind * mix(1.0, smoothstep(0.0, 2.0, hb1(p)) * -0.25 + 1.0, 0.5), u.opt.x * 0.97);
        }
        c = throughGlass(c, ro, rd);
      }
    }
    if (!inside) { c = backdrop(ro, rd); }
    col += c * f32(nbg);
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
    col += c * f32(nfr);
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
    col += throughGlass(c, ro, rd) * f32(nf);
  }
  return vec4f(col * 0.25, 1.0);
}
`;

// ---- bloom and tone mapping ----
export const postWGSL = /* wgsl */`
struct P { a: vec4f }    // x bloom strength, y time, z encode sRGB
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
fn hash(p: vec2f) -> f32 { var q = fract(vec3f(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
@fragment fn final_(v: V) -> @location(0) vec4f {
  var c = textureLoad(src, vec2i(v.pos.xy * vec2f(textureDimensions(src)) / vec2f(textureDimensions(src))), 0).rgb;
  c = textureSampleLevel(src, smp, v.uv, 0.0).rgb;
  c += textureSampleLevel(bloom, smp, v.uv, 0.0).rgb * pu.a.x;
  c /= 1.0 + pu.a.x * 0.9;
  let d = v.uv - 0.5;
  c *= 1.0 - 0.28 * smoothstep(0.15, 0.62, dot(d, d));
  c = aces(c * 1.22);
  if (pu.a.z > 0.5) { c = select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308)); }
  let n = hash(v.pos.xy + fract(pu.a.y) * 371.0) - hash(v.pos.yx * 1.37 + fract(pu.a.y * 1.3) * 113.0);   // triangular
  c += n * (1.3 / 255.0);
  return vec4f(c, 1.0);
}
`;
