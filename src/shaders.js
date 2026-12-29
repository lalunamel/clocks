const common = /* wgsl */`
struct P {
  dt: f32, time: f32, aspect: f32, half: f32,
  steer: f32, stir: f32, fine: f32, diffuse: f32,
  spread: f32, damp: f32, settle: f32, ink: u32,
  nDrops: u32, nSegs: u32, vort: f32, front: f32,
  maxSpeed: f32, frame: u32, pad0: u32, pad1: u32,
};
struct Drop { pos: vec2f, r: f32, grow: f32, push: f32, curl: f32, seed: f32, ink: u32, age: f32, amount: f32, a: f32, b: f32 };
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var samp: sampler;

fn hash(q: vec2f) -> f32 {
  var v = fract(vec3f(q.xyx) * 0.1031);
  v += dot(v, v.yzx + 33.33);
  return fract((v.x + v.y) * v.z);
}
fn noise(x: vec2f) -> f32 {
  let i = floor(x); let f = x - i; let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(hash(i), hash(i + vec2f(1, 0)), u.x), mix(hash(i + vec2f(0, 1)), hash(i + vec2f(1, 1)), u.x), u.y);
}
// divergence-free swirl: curl of a slowly changing noise
fn swirl(x: vec2f, t: f32) -> vec2f {
  let e = 0.08;
  let o = vec2f(t * 0.11, -t * 0.07);
  let o2 = vec2f(-t * 0.05, t * 0.13) + 19.7;
  let psi = vec4f(
    noise(x + vec2f(0, e) + o) + noise(x + vec2f(0, e) + o2),
    noise(x - vec2f(0, e) + o) + noise(x - vec2f(0, e) + o2),
    noise(x + vec2f(e, 0) + o) + noise(x + vec2f(e, 0) + o2),
    noise(x - vec2f(e, 0) + o) + noise(x - vec2f(e, 0) + o2));
  return vec2f(psi.x - psi.y, -(psi.z - psi.w)) / (2.0 * e);
}
`;

// signed field for the digits: distance to the skeleton and its gradient
export const sdf = common + /* wgsl */`
@group(0) @binding(2) var<storage, read> segs: array<vec4f>;
@group(0) @binding(3) var out: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(out));
  if (any(vec2f(id.xy) >= size)) { return; }
  let x = (vec2f(id.xy) + 0.5) / size.y;
  var best = 1e3; var dir = vec2f(0);
  for (var i = 0u; i < p.nSegs; i++) {
    let s = segs[i]; let pa = x - s.xy; let ba = s.zw - s.xy;
    let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-9), 0.0, 1.0);
    let v = pa - ba * h; let d = length(v);
    if (d < best) { best = d; dir = v / max(d, 1e-5); }
  }
  textureStore(out, id.xy, vec4f(best, dir, 0));
}
`;

export const advectVel = common + /* wgsl */`
@group(0) @binding(2) var vel: texture_2d<f32>;
@group(0) @binding(3) var out: texture_storage_2d<rgba16float, write>;
@group(0) @binding(4) var<storage, read> drops: array<Drop>;
@group(0) @binding(5) var dye: texture_2d<f32>;
fn curlAt(uv: vec2f, e: vec2f) -> f32 {
  return (textureSampleLevel(vel, samp, uv + vec2f(e.x, 0), 0.0).y - textureSampleLevel(vel, samp, uv - vec2f(e.x, 0), 0.0).y)
       - (textureSampleLevel(vel, samp, uv + vec2f(0, e.y), 0.0).x - textureSampleLevel(vel, samp, uv - vec2f(0, e.y), 0.0).x);
}
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(out));
  if (any(vec2f(id.xy) >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / size;
  let x = uv * vec2f(p.aspect, 1.0);
  let v0 = textureSampleLevel(vel, samp, uv, 0.0).xy;
  var v = textureSampleLevel(vel, samp, uv - v0 * p.dt / vec2f(p.aspect, 1.0), 0.0).xy;
  v *= exp(-p.damp * p.dt);
  // large stirring currents
  v += swirl(x * 2.6, p.time) * (p.stir * p.stir * 0.050 * p.dt) + swirl(x * 7.0 + 5.0, p.time * 1.7) * (p.stir * 0.010 * p.dt);
  // small curls
  v += swirl(x * 19.0 + 11.0, p.time * 2.3) * (p.fine * 0.0032 * p.dt);
  // each landing drop sets off lobes and little vortices around its rim
  for (var i = 0u; i < p.nDrops; i++) {
    let d = drops[i]; let q = x - d.pos; let l = length(q);
    let reach = d.r * 2.2;
    if (l > reach || l < 1e-5) { continue; }
    let th = atan2(q.y, q.x) + 2.4 * (noise(q / d.r * 0.9 + d.seed * 3.0) - 0.5);
    let lobes = 3.0 + floor(fract(d.seed * 7.13) * 4.0);
    let k = (l - d.r) / (d.r * 0.55);
    let env = exp(-k * k);
    let n = q / l;
    let radial = sin(th * lobes + d.seed) + 0.6 * sin(th * (lobes * 2.0 + 1.0) - d.seed * 3.0);
    let tang = cos(th * lobes + d.seed * 2.0);
    v += (n * radial + vec2f(-n.y, n.x) * tang * 0.8) * env * d.curl * d.grow * 0.22 * p.dt / max(d.r, 0.012) * min(d.r * 3.0, 0.06);
  }
  // thin water keeps its eddies: push them back into shape
  if (p.vort > 0.0) {
    let e = 1.0 / size;
    let w = curlAt(uv, e);
    var g = vec2f(abs(curlAt(uv + vec2f(e.x, 0), e)) - abs(curlAt(uv - vec2f(e.x, 0), e)),
                  abs(curlAt(uv + vec2f(0, e.y), e)) - abs(curlAt(uv - vec2f(0, e.y), e)));
    g /= length(g) + 1e-6;
    v += vec2f(g.y, -g.x) * w * p.vort * 5.0 * p.dt;
  }
  // dye is heavier than water: its fronts roll up and finger
  if (p.front > 0.0) {
    let e = vec2f(0.012 / p.aspect, 0.012);
    let gx = sqrt(textureSampleLevel(dye, samp, uv + vec2f(e.x, 0), 0.0).x) - sqrt(textureSampleLevel(dye, samp, uv - vec2f(e.x, 0), 0.0).x);
    let gy = sqrt(textureSampleLevel(dye, samp, uv + vec2f(0, e.y), 0.0).x) - sqrt(textureSampleLevel(dye, samp, uv - vec2f(0, e.y), 0.0).x);
    let n = vec2f(gx, gy);
    v += vec2f(-n.y, n.x) / (1.0 + length(n)) * (noise(x * 16.0 + vec2f(p.time * 0.2, 0.0)) - 0.5) * p.front * 0.22 * p.dt;
  }
  // still walls
  let margin = select(vec2f(3.0) / size, vec2f(0.05 / p.aspect, 0.05), p.vort > 0.0);
  let edge = smoothstep(vec2f(0.0), margin, uv) * smoothstep(vec2f(0.0), margin, 1.0 - uv);
  let sp = length(v);
  if (sp > p.maxSpeed) { v *= p.maxSpeed / sp; }
  textureStore(out, id.xy, vec4f(v * edge, 0, 0));
}
`;

export const divergence = common + /* wgsl */`
@group(0) @binding(2) var vel: texture_2d<f32>;
@group(0) @binding(3) var out: texture_storage_2d<r32float, write>;
@group(0) @binding(4) var<storage, read> drops: array<Drop>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(textureDimensions(out)); let c = vec2i(id.xy);
  if (any(c >= size)) { return; }
  let h = 1.0 / f32(size.y);
  let l = textureLoad(vel, max(c - vec2i(1, 0), vec2i(0)), 0).x;
  let r = textureLoad(vel, min(c + vec2i(1, 0), size - 1), 0).x;
  let t = textureLoad(vel, max(c - vec2i(0, 1), vec2i(0)), 0).y;
  let b = textureLoad(vel, min(c + vec2i(0, 1), size - 1), 0).y;
  var div = (r - l + b - t) / (2.0 * h);
  // a growing drop pushes the water aside
  let x = (vec2f(c) + 0.5) * h;
  for (var i = 0u; i < p.nDrops; i++) {
    let d = drops[i]; let q = x - d.pos; let rr = max(d.r, 1.5 * h);
    let k = dot(q, q) / (rr * rr);
    if (k < 4.0) { div -= d.push * d.grow * exp(-k * k); }
  }
  textureStore(out, id.xy, vec4f(div * h * h, 0, 0, 0));
}
`;

export const jacobi = /* wgsl */`
@group(0) @binding(0) var prs: texture_2d<f32>;
@group(0) @binding(1) var div: texture_2d<f32>;
@group(0) @binding(2) var out: texture_storage_2d<r32float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(textureDimensions(out)); let c = vec2i(id.xy);
  if (any(c >= size)) { return; }
  let s = textureLoad(prs, max(c - vec2i(1, 0), vec2i(0)), 0).x + textureLoad(prs, min(c + vec2i(1, 0), size - 1), 0).x
        + textureLoad(prs, max(c - vec2i(0, 1), vec2i(0)), 0).x + textureLoad(prs, min(c + vec2i(0, 1), size - 1), 0).x;
  textureStore(out, id.xy, vec4f((s - textureLoad(div, c, 0).x) * 0.25, 0, 0, 0));
}
`;

export const project = /* wgsl */`
@group(0) @binding(0) var prs: texture_2d<f32>;
@group(0) @binding(1) var vel: texture_2d<f32>;
@group(0) @binding(2) var out: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(textureDimensions(out)); let c = vec2i(id.xy);
  if (any(c >= size)) { return; }
  let g = vec2f(
    textureLoad(prs, min(c + vec2i(1, 0), size - 1), 0).x - textureLoad(prs, max(c - vec2i(1, 0), vec2i(0)), 0).x,
    textureLoad(prs, min(c + vec2i(0, 1), size - 1), 0).x - textureLoad(prs, max(c - vec2i(0, 1), vec2i(0)), 0).x) * 0.5 * f32(size.y);
  textureStore(out, id.xy, vec4f(textureLoad(vel, c, 0).xy - g, 0, 0));
}
`;

// Ink transport: forward step, then a MacCormack correction that keeps edges and filaments sharp.
const dyeVel = common + /* wgsl */`
@group(0) @binding(2) var vel: texture_2d<f32>;
@group(0) @binding(3) var field: texture_2d<f32>;
fn velocity(uv: vec2f) -> vec2f {
  let x = uv * vec2f(p.aspect, 1.0);
  var v = textureSampleLevel(vel, samp, uv, 0.0).xy;
  v += swirl(x * 34.0 + 3.0, p.time * 2.9) * (p.fine * 0.00045);
  if (p.steer > 0.0) {
    // Hidden help: a slow flow along the strokes draws blots into filaments that follow the digit. It runs
    // along the contours and never gathers ink: anything that pulls ink inward also copies it elsewhere.
    let f = textureSampleLevel(field, samp, uv, 0.0);
    let ridge = smoothstep(0.7, 0.95, length(f.yz));   // nothing where two strokes are equally near
    let n = f.yz / max(length(f.yz), 1e-4);
    let along = noise(x * 9.0 + vec2f(0.0, p.time * 0.08)) - 0.5;
    v += vec2f(-n.y, n.x) * along * 0.024 * p.steer * ridge * (1.0 - smoothstep(p.half, p.half * 2.0, f.x));
  }
  return v;
}
`;

export const advectDye = dyeVel + /* wgsl */`
@group(0) @binding(4) var srcA: texture_2d<f32>;
@group(0) @binding(5) var srcB: texture_2d<f32>;
@group(0) @binding(6) var outA: texture_storage_2d<rgba16float, write>;
@group(0) @binding(7) var outB: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(outA));
  if (any(vec2f(id.xy) >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / size;
  let from_ = uv - velocity(uv) * p.dt / vec2f(p.aspect, 1.0);
  textureStore(outA, id.xy, textureSampleLevel(srcA, samp, from_, 0.0));
  textureStore(outB, id.xy, textureSampleLevel(srcB, samp, from_, 0.0));
}
`;

export const correctDye = dyeVel + /* wgsl */`
@group(0) @binding(4) var srcA: texture_2d<f32>;
@group(0) @binding(5) var srcB: texture_2d<f32>;
@group(0) @binding(6) var fwdA: texture_2d<f32>;
@group(0) @binding(7) var fwdB: texture_2d<f32>;
@group(0) @binding(8) var outA: texture_storage_2d<rgba16float, write>;
@group(0) @binding(9) var outB: texture_storage_2d<rgba16float, write>;

struct Two { a: vec4f, b: vec4f };
fn correct(c: vec2i, size: vec2i, src: texture_2d<f32>, fwd: texture_2d<f32>, back: vec4f, px: vec2f) -> vec4f {
  let base = vec2i(floor(px - 0.5));
  let q0 = textureLoad(src, clamp(base, vec2i(0), size - 1), 0);
  let q1 = textureLoad(src, clamp(base + vec2i(1, 0), vec2i(0), size - 1), 0);
  let q2 = textureLoad(src, clamp(base + vec2i(0, 1), vec2i(0), size - 1), 0);
  let q3 = textureLoad(src, clamp(base + vec2i(1, 1), vec2i(0), size - 1), 0);
  let v = textureLoad(fwd, c, 0) + 0.5 * (textureLoad(src, c, 0) - back);
  return clamp(v, min(min(q0, q1), min(q2, q3)), max(max(q0, q1), max(q2, q3)));
}

@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(textureDimensions(outA)); let c = vec2i(id.xy);
  if (any(c >= size)) { return; }
  let uv = (vec2f(c) + 0.5) / vec2f(size);
  let step_ = velocity(uv) * p.dt / vec2f(p.aspect, 1.0);
  let px = (uv - step_) * vec2f(size);
  var a = correct(c, size, srcA, fwdA, textureSampleLevel(fwdA, samp, uv + step_, 0.0), px);
  var b = correct(c, size, srcB, fwdB, textureSampleLevel(fwdB, samp, uv + step_, 0.0), px);

  // diffusion; later in the minute it reaches further
  let k = min(0.85, p.diffuse * p.dt * 3.0);
  if (k > 0.0005) {
    // the ring turns each pixel and step, so a wide reach leaves no pattern
    let turn = hash(vec2f(id.xy) + fract(p.time * 7.31) * 91.0) * 1.5708;
    let off = vec2f(cos(turn), sin(turn)) * p.spread * (f32(size.y) / 900.0) / vec2f(size);
    let perp = vec2f(-off.y * f32(size.y) / f32(size.x), off.x * f32(size.x) / f32(size.y));
    let ga = 0.25 * (textureSampleLevel(fwdA, samp, uv + off, 0.0) + textureSampleLevel(fwdA, samp, uv - off, 0.0)
                   + textureSampleLevel(fwdA, samp, uv + perp, 0.0) + textureSampleLevel(fwdA, samp, uv - perp, 0.0));
    let gb = 0.25 * (textureSampleLevel(fwdB, samp, uv + off, 0.0) + textureSampleLevel(fwdB, samp, uv - off, 0.0)
                   + textureSampleLevel(fwdB, samp, uv + perp, 0.0) + textureSampleLevel(fwdB, samp, uv - perp, 0.0));
    a = mix(a, ga, k); b = mix(b, gb, k);
  }
  // end of the minute: the last pale patches take up the ink, unevenly, as pigment sinking in would
  if (p.settle > 0.0) {
    let x = uv * vec2f(p.aspect, 1.0);
    let s = 1.0 - exp(-p.settle * p.settle * p.dt * (0.15 + 1.3 * noise(x * 6.0 + p.time * 0.05)));
    var ta = vec4f(0); var tb = vec4f(0);
    if (p.ink < 4u) { ta[p.ink] = 1.0; } else { tb[p.ink - 4u] = 1.0; }
    a = mix(a, ta, s); b = mix(b, tb, s);
  }
  // the six shares always add to one, so colour cannot drift over time
  a = max(a, vec4f(0)); b = max(b, vec4f(0));
  let sum = max(a.x + a.y + a.z + a.w + b.x + b.y, 1e-4);
  textureStore(outA, id.xy, a / sum);
  textureStore(outB, id.xy, vec4f(b.xy / sum, 0, 0));
}
`;

// drops laid onto the ink as soft, ragged discs
export const stamp = common + /* wgsl */`
@group(0) @binding(2) var<storage, read> drops: array<Drop>;
struct V { @builtin(position) pos: vec4f, @location(0) q: vec2f, @location(1) @interpolate(flat) i: u32 };
@vertex fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> V {
  let d = drops[i];
  let q = vec2f(f32(v & 1u), f32(v >> 1u)) * 2.0 - 1.0;
  let x = d.pos + q * d.r * 1.6;
  var o: V;
  o.pos = vec4f(x.x / p.aspect * 2.0 - 1.0, 1.0 - x.y * 2.0, 0, 1);
  o.q = q * 1.6; o.i = i;
  return o;
}
struct O { @location(0) a: vec4f, @location(1) b: vec4f };
@fragment fn fs(v: V) -> O {
  let d = drops[v.i];
  let l = length(v.q);
  let n = v.q / max(l, 1e-4);
  let rag = 1.0 + 0.34 * (noise(n * 2.3 + d.seed) - 0.5) + 0.22 * (noise(n * 6.0 - d.seed * 2.0) - 0.5)
          + 0.16 * (noise(v.q * 7.0 + d.seed * 5.0) - 0.5);
  let k = l / rag;
  // denser at the rim, like a drop spreading on water
  let body = 1.0 - smoothstep(0.72, 1.12, k);
  let core = 0.86 + 0.14 * smoothstep(0.2, 0.85, k);
  let alpha = clamp(body * core * d.amount, 0.0, 1.0);
  if (alpha < 0.002) { discard; }
  var a = vec4f(0); var b = vec4f(0);
  if (d.ink < 4u) { a[d.ink] = 1.0; } else { b[d.ink - 4u] = 1.0; }
  // blend: source colour replaces by alpha
  var o: O;
  o.a = vec4f(a.xyz, a.w) * alpha; o.b = vec4f(b.xy * alpha, 0, 0);
  return o;
}
@fragment fn keep(v: V) -> O {
  // first pass of the two-pass blend: scales what is there by (1 - alpha)
  let d = drops[v.i];
  let l = length(v.q);
  let n = v.q / max(l, 1e-4);
  let rag = 1.0 + 0.34 * (noise(n * 2.3 + d.seed) - 0.5) + 0.22 * (noise(n * 6.0 - d.seed * 2.0) - 0.5)
          + 0.16 * (noise(v.q * 7.0 + d.seed * 5.0) - 0.5);
  let k = l / rag;
  let alpha = clamp((1.0 - smoothstep(0.72, 1.12, k)) * (0.86 + 0.14 * smoothstep(0.2, 0.85, k)) * d.amount, 0.0, 1.0);
  if (alpha < 0.002) { discard; }
  var o: O;
  o.a = vec4f(alpha); o.b = vec4f(alpha);
  return o;
}
`;

export const show = /* wgsl */`
struct R {
  ks: array<array<vec4f, 3>, 6>,
  lab: array<vec4f, 6>,
  off: array<vec4f, 6>,
  toRGB: array<array<vec4f, 3>, 3>,
  size: vec2f, aspect: f32, time: f32,
  ripples: array<vec4f, 12>,
  mode: f32, under: f32, over: f32, tint: f32,
};
@group(0) @binding(0) var<uniform> u: R;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var inkA: texture_2d<f32>;
@group(0) @binding(3) var inkB: texture_2d<f32>;

@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0, 1);
}

fn oklab(c: vec3f) -> vec3f {
  let l = pow(max(dot(c, vec3f(0.4122214708, 0.5363325363, 0.0514459929)), 0.0), 1.0 / 3.0);
  let m = pow(max(dot(c, vec3f(0.2119034982, 0.6806995451, 0.1073969566)), 0.0), 1.0 / 3.0);
  let s = pow(max(dot(c, vec3f(0.0883024619, 0.2817188376, 0.6299787005)), 0.0), 1.0 / 3.0);
  return vec3f(dot(vec3f(l, m, s), vec3f(0.2104542553, 0.793617785, -0.0040720468)),
               dot(vec3f(l, m, s), vec3f(1.9779984951, -2.428592205, 0.4505937099)),
               dot(vec3f(l, m, s), vec3f(0.0259040371, 0.7827717662, -0.808675766)));
}
fn linear(lab: vec3f) -> vec3f {
  let l = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  let m = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  let s = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
  let q = vec3f(l * l * l, m * m * m, s * s * s);
  return vec3f(dot(q, vec3f(4.0767416621, -3.3077115913, 0.2309699292)),
               dot(q, vec3f(-1.2684380046, 2.6097574011, -0.3413193965)),
               dot(q, vec3f(-0.0041960863, -0.7034186147, 1.7076147010)));
}

fn colour(uv: vec2f) -> vec3f {
  let a = textureSampleLevel(inkA, samp, uv, 0.0);
  let b = textureSampleLevel(inkB, samp, uv, 0.0);
  var w = array<f32, 6>(a.x, a.y, a.z, a.w, b.x, b.y);
  if (u.mode > 0.5) {
    let c = 1.0 - exp(-u.tint * max(a.x, 0.0));
    w = array<f32, 6>(0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
    w[u32(u.under)] = 1.0 - c;
    w[u32(u.over)] += c;
  }
  var k0 = vec4f(0); var k1 = vec4f(0); var k2 = vec4f(0);
  var lab = vec3f(0); var off = vec3f(0); var sum = 0.0;
  for (var i = 0; i < 6; i++) {
    let c = max(w[i], 0.0);
    k0 += c * u.ks[i][0]; k1 += c * u.ks[i][1]; k2 += c * u.ks[i][2];
    lab += c * u.lab[i].xyz; off += c * u.off[i].xyz; sum += c;
  }
  sum = max(sum, 1e-4);
  k0 /= sum; k1 /= sum; k2 /= sum; lab /= sum; off /= sum;
  let r0 = 1.0 + k0 - sqrt(k0 * k0 + 2.0 * k0);
  let r1 = 1.0 + k1 - sqrt(k1 * k1 + 2.0 * k1);
  let r2 = 1.0 + k2 - sqrt(k2 * k2 + 2.0 * k2);
  var rgb = vec3f(0);
  for (var c = 0; c < 3; c++) {
    rgb[c] = dot(r0, u.toRGB[c][0]) + dot(r1, u.toRGB[c][1]) + dot(r2, u.toRGB[c][2]);
  }
  // hue and strength from the pigment mix, lightness from the share of each ink, so pale inks cover as well as dark
  let km = oklab(max(rgb, vec3f(0))) + off;
  return vec3f(mix(km.x, lab.x, 0.8), mix(km.yz, lab.yz, 0.6));
}

@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  var uv = pos.xy / u.size;
  if (u.mode > 0.5) { uv = 0.5 + (uv - 0.5) * 0.91; }
  var x = uv * vec2f(u.aspect, 1.0);
  // ripples where drops land bend the view a little and catch the light
  var glint = 0.0; var bend = vec2f(0);
  for (var i = 0; i < 12; i++) {
    let rp = u.ripples[i];
    if (rp.w <= 0.0) { continue; }
    let q = x - rp.xy; let l = length(q);
    let front = rp.z + 0.004;
    let k = (l - front) / 0.012;
    if (abs(k) > 2.5 || l < 1e-4) { continue; }
    let slope = -2.0 * k * exp(-k * k) * rp.w;
    bend += q / l * slope * 0.0022;
    glint += dot(q / l, vec2f(-0.55, -0.83)) * slope;
  }
  uv += bend / vec2f(u.aspect, 1.0);
  var lab = colour(uv);
  // a little depth: ink boundaries lit from above left
  let px = 2.0 / vec2f(textureDimensions(inkA));
  let dl = colour(uv + px * vec2f(0.8, 1.2)).x - colour(uv - px * vec2f(0.8, 1.2)).x;
  lab.x += clamp(dl * 0.10, -0.03, 0.03) + glint * 0.03;
  var rgb = linear(lab);
  let v = (pos.xy / u.size - vec2f(0.45, 0.38)) * vec2f(u.aspect, 1.0);
  rgb *= 1.035 - 0.11 * dot(v, v) / (1.0 + 0.25 * u.aspect * u.aspect);
  rgb = clamp(rgb, vec3f(0), vec3f(1));
  let srgb = select(1.055 * pow(rgb, vec3f(1.0 / 2.4)) - 0.055, rgb * 12.92, rgb <= vec3f(0.0031308));
  let dither = fract(52.9829189 * fract(dot(pos.xy, vec2f(0.06711056, 0.00583715)))) - 0.5;
  return vec4f(srgb + dither / 255.0, 1.0);
}
`;

// Spreading dye (amount versions): one number per pixel, how much of the new ink is in the water.
export const correctAmount = dyeVel + /* wgsl */`
@group(0) @binding(4) var src: texture_2d<f32>;
@group(0) @binding(6) var fwd: texture_2d<f32>;
@group(0) @binding(8) var out: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(textureDimensions(out)); let c = vec2i(id.xy);
  if (any(c >= size)) { return; }
  let uv = (vec2f(c) + 0.5) / vec2f(size);
  let step_ = velocity(uv) * p.dt / vec2f(p.aspect, 1.0);
  let base = vec2i(floor((uv - step_) * vec2f(size) - 0.5));
  let q0 = textureLoad(src, clamp(base, vec2i(0), size - 1), 0).x;
  let q1 = textureLoad(src, clamp(base + vec2i(1, 0), vec2i(0), size - 1), 0).x;
  let q2 = textureLoad(src, clamp(base + vec2i(0, 1), vec2i(0), size - 1), 0).x;
  let q3 = textureLoad(src, clamp(base + vec2i(1, 1), vec2i(0), size - 1), 0).x;
  var a = textureLoad(fwd, c, 0).x + 0.5 * (textureLoad(src, c, 0).x - textureSampleLevel(fwd, samp, uv + step_, 0.0).x);
  a = clamp(a, min(min(q0, q1), min(q2, q3)), max(max(q0, q1), max(q2, q3)));

  // diffusion: a ring of eight whose reach cycles from fine to wide, so edges soften first and then far off
  let k = min(0.8, p.diffuse * p.dt * 4.0);
  let octave = f32(p.frame % 4u);
  let reach = max(1.0, p.spread * exp2(-octave)) * f32(size.y) / 900.0;
  let turn = f32(p.frame) * 0.3;
  var ring = 0.0;
  for (var i = 0; i < 8; i++) {
    let t = turn + f32(i) * 0.7853982;
    ring += textureSampleLevel(fwd, samp, uv + vec2f(cos(t), sin(t)) * reach / vec2f(size), 0.0).x;
  }
  a = mix(a, ring * 0.125, k);
  // end of the minute: any water still pale takes up the dye
  if (p.settle > 0.0) {
    let s = 1.0 - exp(-p.settle * p.settle * p.dt * 1.2);
    a = mix(a, max(a, 1.1), s);
  }
  textureStore(out, id.xy, vec4f(max(a, 0.0), 0, 0, 0));
}
`;

export const pour = common + /* wgsl */`
@group(0) @binding(2) var<storage, read> drops: array<Drop>;
struct V { @builtin(position) pos: vec4f, @location(0) q: vec2f, @location(1) @interpolate(flat) i: u32 };
@vertex fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> V {
  let d = drops[i];
  let q = vec2f(f32(v & 1u), f32(v >> 1u)) * 2.0 - 1.0;
  let x = d.pos + q * d.r * 1.6;
  var o: V;
  o.pos = vec4f(x.x / p.aspect * 2.0 - 1.0, 1.0 - x.y * 2.0, 0, 1);
  o.q = q * 1.6; o.i = i;
  return o;
}
struct O { @location(0) a: vec4f, @location(1) b: vec4f };
@fragment fn fs(v: V) -> O {
  let d = drops[v.i];
  let l = length(v.q);
  let n = v.q / max(l, 1e-4);
  let rag = 1.0 + 0.5 * (noise(n * 2.3 + d.seed) - 0.5) + 0.35 * (noise(n * 5.0 - d.seed * 2.0) - 0.5);
  var o: O;
  o.a = vec4f((1.0 - smoothstep(0.55, 1.25, l / rag)) * d.amount, 0, 0, 0);
  o.b = vec4f(0);
  return o;
}
`;
