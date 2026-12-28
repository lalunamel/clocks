// One rasterised pass with 4x MSAA. Shading ends in display values, so the resolve gives clean edges.
import { FACE, GRID, LIGHT, LEAN } from './config.js';
import { frameMesh, sheetMesh, coveMesh, cableMesh, cablePath, COVE, CENTRE_Y } from './meshes.js';
import { radiance } from './light.js';

const f = x => (Number.isInteger(x) ? x + '.0' : String(x)), v3 = a => `vec3f(${a.map(f).join(', ')})`;
const unit = a => { const l = Math.hypot(...a); return a.map(x => x / l); };
const cable = cablePath().slice(0, 48);

const common = /* wgsl */`
const SIZE = ${f(FACE.size)}; const DEPTH = ${f(FACE.depth)}; const CY = ${f(CENTRE_Y)};
const LC = ${f(Math.cos(LEAN))}; const LS = ${f(Math.sin(LEAN))};
fn toWorldDir(p: vec3f) -> vec3f { return vec3f(p.x, p.y * LC + p.z * LS, -p.y * LS + p.z * LC); }
fn toClockDir(p: vec3f) -> vec3f { return vec3f(p.x, p.y * LC - p.z * LS, p.y * LS + p.z * LC); }
fn toWorld(p: vec3f) -> vec3f { return toWorldDir(p) + vec3f(0.0, CY, 0.0); }
fn lobe(d: vec3f, m: vec3f, sharp: f32, rough: f32) -> f32 {       // a light seen through a blurred reflection
  let s = sharp * rough / (sharp + rough); return s / sharp * exp(s * (dot(d, m) - 1.0));
}
fn room(d: vec3f, rough: f32) -> vec3f {
  var c = mix(${v3(LIGHT.down)}, ${v3(LIGHT.up)}, smoothstep(0.0, 1.0, d.y * 0.5 + 0.5));
  ${LIGHT.lobes.map(l => `c += ${v3(l.rgb)} * lobe(d, ${v3(unit(l.dir))}, ${f(l.sharp)}, rough);`).join('\n  ')}
  return c;
}
`;

const scene = common + /* wgsl */`
struct U { vp: mat4x4f, eye: vec4f, albedo: vec4f, flatE: vec4f, view: vec4f };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var heightTex: texture_2d<f32>;
@group(0) @binding(3) var litTex: texture_2d<f32>;
@group(0) @binding(4) var coveTex: texture_2d<f32>;
const REGION = vec2f(${f(GRID.nx * GRID.h)}, ${f(GRID.ny * GRID.h)}); const CELLS = vec2f(${f(GRID.nx)}, ${f(GRID.ny)});

fn hash(p: vec2f) -> f32 { var q = fract(vec3f(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
fn noise(p: vec2f) -> f32 { let i = floor(p); let t = fract(p); let s = t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
  return mix(mix(hash(i), hash(i + vec2f(1.0, 0.0)), s.x), mix(hash(i + vec2f(0.0, 1.0)), hash(i + 1.0), s.x), s.y) - 0.5; }
fn fade(cell: f32, px: f32) -> f32 { return 1.0 - smoothstep(0.25, 0.8, px / cell); }     // drop texture finer than a pixel

fn finish(c0: vec3f, frag: vec2f) -> vec4f {
  let r = (frag / u.view.xy - 0.5) * vec2f(min(u.view.x / u.view.y, 1.8), 1.0);
  var c = c0 * (1.0 - 0.38 * smoothstep(0.1, 1.5, dot(r, r) * 1.6)) * u.view.z;
  c = c * (1.0 + c * 0.10) / (1.0 + c * 0.42);                                            // soft shoulder
  c = select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c < vec3f(0.0031308));
  let dither = fract(52.9829189 * fract(dot(floor(frag), vec2f(0.06711056, 0.00583715)))) - 0.5;
  return vec4f(c + dither / 255.0, 1.0);
}

struct V { @builtin(position) pos: vec4f, @location(0) world: vec3f, @location(1) n: vec3f, @location(2) local: vec3f, @location(3) along: f32 };

// ---- sheet
fn cubic(tex: texture_2d<f32>, uv: vec2f) -> vec4f {                // smooth between cells: B-spline from four bilinear reads
  let p = uv * CELLS - 0.5; let i = floor(p); let t = p - i;
  let w0 = (1.0 - t) * (1.0 - t) * (1.0 - t) / 6.0; let w1 = 2.0 / 3.0 - 0.5 * t * t * (2.0 - t); let w3 = t * t * t / 6.0; let w2 = 1.0 - w0 - w1 - w3;
  let a = w0 + w1; let b = w2 + w3; let pa = (i - 0.5 + w1 / a) / CELLS; let pb = (i + 1.5 + w3 / b) / CELLS;
  return a.y * (a.x * textureSampleLevel(tex, smp, pa, 0.0) + b.x * textureSampleLevel(tex, smp, vec2f(pb.x, pa.y), 0.0))
       + b.y * (a.x * textureSampleLevel(tex, smp, vec2f(pa.x, pb.y), 0.0) + b.x * textureSampleLevel(tex, smp, pb, 0.0));
}
fn uvOf(p: vec2f) -> vec2f { return vec2f(p.x, -p.y) / REGION + 0.5; }
@vertex fn sheetV(@location(0) p: vec2f) -> V {
  let d = cubic(heightTex, clamp(uvOf(p), vec2f(0.0), vec2f(1.0))).x;
  let l = vec3f(p, -${f(FACE.recess)} - d); let w = toWorld(l); var o: V;
  o.pos = u.vp * vec4f(w, 1.0); o.world = w; o.local = l; o.n = vec3f(0.0, 0.0, 1.0); o.along = 0.0; return o;
}
@fragment fn sheetF(v: V) -> @location(0) vec4f {
  let p = v.local.xy; let uv = clamp(uvOf(p), vec2f(0.0), vec2f(1.0)); let px = length(fwidth(p)) * 0.7;
  let e = vec2f(0.5) / CELLS; let h = ${f(GRID.h)};
  let gx = (cubic(heightTex, uv + vec2f(e.x, 0.0)).x - cubic(heightTex, uv - vec2f(e.x, 0.0)).x) / h;
  let gy = (cubic(heightTex, uv + vec2f(0.0, e.y)).x - cubic(heightTex, uv - vec2f(0.0, e.y)).x) / h;
  var g = vec2f(gx, -gy); let lit = cubic(litTex, uv);
  // moulded rubber: a fine grain, a slow unevenness, a rounded edge where it goes into the frame
  let grain = noise(p / 0.35) * fade(0.35, px) + 0.8 * noise(p / 0.8 + 7.0) * fade(0.8, px);
  let g2 = vec2f(noise(p / 0.6 + 31.0), noise(p / 0.6 + 77.0)) * fade(0.6, px);
  let wave = vec2f(noise(p / 70.0 + 3.0), noise(p / 70.0 + 9.0)) * 0.012;
  let half = ${f(FACE.size / 2 - FACE.lip - FACE.gap)}; let inset = half - abs(p); let rim = smoothstep(vec2f(1.8), vec2f(0.0), inset);
  g += sign(p) * rim * rim * 1.6;
  let n = normalize(vec3f(g + g2 * 0.035 + wave, 1.0));
  let N = toWorldDir(n); let E = normalize(u.eye.xyz - v.world); let nv = max(dot(N, E), 0.02);
  var irr = lit.rgb;
  // the precomputed light knows the grooves; grain, waves and rim only tilt the surface a little
  let key = ${v3(unit(LIGHT.lobes[0].dir))}; let tilt = dot(toWorldDir(vec3f(g2 * 0.035 + wave + sign(p) * rim * rim * 0.9, 0.0)), key);
  irr *= max(1.0 + 1.1 * tilt, 0.1) * (1.0 - 0.55 * max(rim.x, rim.y));
  let toKey = (p.x * -0.62 + p.y * 0.62) / 200.0; irr *= 1.0 + 0.2 * toKey;               // the window is near: light falls off across the face
  let base = u.albedo.rgb * (1.0 + 0.10 * grain + 0.03 * noise(p / 23.0));
  let F = 0.04 + 0.96 * pow(1.0 - nv, 5.0) * 0.55; let R = reflect(-E, N);
  let spec = room(R, 7.0) * F * smoothstep(0.0, 1.0, lit.a) * (1.0 - 0.7 * max(rim.x, rim.y));
  var c = base * irr / 3.14159 + spec;
  let corner = max(vec2f(3.0) - inset, vec2f(0.0)); let out = length(corner) - 3.0;         // small corner radius
  c = mix(c, vec3f(0.004), smoothstep(-px, px, out));
  return finish(c, v.pos.xy);
}

// ---- frame, back and gap
@vertex fn clockV(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) along: f32) -> V {
  let w = toWorld(p); var o: V; o.pos = u.vp * vec4f(w, 1.0); o.world = w; o.local = p; o.n = n; o.along = along; return o;
}
@fragment fn frameF(v: V) -> @location(0) vec4f {
  let E = normalize(u.eye.xyz - v.world); let nl = normalize(v.n);
  // satin coating over brushed aluminium: fine lines along each bar
  let across = select(v.local.z, SIZE * 0.5 - max(abs(v.local.x), abs(v.local.y)), abs(nl.z) > 0.7); let px = max(fwidth(across), 0.0001);
  let line = noise(vec2f(across / 0.16, v.along / 28.0)) * fade(0.16, px) + 0.8 * noise(vec2f(across / 0.6 + 40.0, v.along / 60.0)) * fade(0.6, px);
  let N = normalize(toWorldDir(nl)); let R = reflect(-E, N); let nv = max(dot(N, E), 0.0);
  let bar = 3.14159; var irr = room(N, 1.6) * bar;                                         // broad blur stands in for irradiance
  let F = 0.62 + 0.3 * pow(1.0 - nv, 5.0);
  var c = vec3f(0.80, 0.805, 0.81) * 1.55 * (irr * 0.42 / 3.14159 + room(R, 26.0) * F * 0.75) * (1.0 + 0.06 * line);
  let low = clamp(v.world.y / 45.0, 0.0, 1.0); if (N.y < -0.5) { c *= 0.15 + 0.5 * low; } else { c *= 0.72 + 0.28 * low; }
  let inner = smoothstep(SIZE * 0.5 - ${f(FACE.lip)} + 0.15, SIZE * 0.5 - ${f(FACE.lip)} - 0.02, max(abs(v.local.x), abs(v.local.y)));
  c *= 1.0 - 0.96 * inner * smoothstep(-0.6, -2.2, v.local.z);
  return finish(c, v.pos.xy);
}
@fragment fn darkF(v: V) -> @location(0) vec4f { return finish(vec3f(0.004), v.pos.xy); }

// ---- backdrop and lead
@vertex fn worldV(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) along: f32) -> V {
  var o: V; o.pos = u.vp * vec4f(p, 1.0); o.world = p; o.local = p; o.n = n; o.along = along; return o;
}
var<private> cable: array<vec2f, ${cable.length}> = array<vec2f, ${cable.length}>(${cable.map(p => `vec2f(${f(p[0])}, ${f(p[1])})`).join(', ')});
fn pool(p: vec3f) -> f32 { let d = (p - vec3f(-120.0, 260.0, -150.0)) / vec3f(1150.0, 900.0, 1100.0); return 0.50 + 0.50 * exp(-dot(d, d)); }
@fragment fn coveF(v: V) -> @location(0) vec4f {
  let N = normalize(v.n); let p = vec2f(v.world.x, v.along); let px = length(fwidth(p)) * 0.7;
  let shadow = textureSampleLevel(coveTex, smp, vec2f(p.x / 2400.0 + 0.5, (v.along + 1100.0) / 2400.0), 0.0).x;
  var c = vec3f(0.80, 0.79, 0.775) * room(N, 1.5) * 1.42 * shadow * pool(v.world);
  c *= 1.0 + 0.022 * noise(p / 1.7) * fade(1.7, px) + 0.02 * noise(p / 6.0) * fade(6.0, px) + 0.02 * noise(p / 190.0);
  if (v.world.y < 1.0) {                                            // contact shadow under the lead
    var d = 1e6; for (var i = 0; i < ${cable.length - 1}; i++) { let a = cable[i]; let b = cable[i + 1] - a; let q = v.world.xz - vec2f(1.4, 0.6) - a;
      d = min(d, length(q - b * clamp(dot(q, b) / dot(b, b), 0.0, 1.0))); }
    c *= 1.0 - 0.55 * exp(-d * d / 14.0) - 0.12 * exp(-d / 9.0);
  }
  return finish(c, v.pos.xy);
}
@fragment fn cableF(v: V) -> @location(0) vec4f {
  let N = normalize(v.n); let E = normalize(u.eye.xyz - v.world);
  let shadow = textureSampleLevel(coveTex, smp, vec2f(v.world.x / 2400.0 + 0.5, (-v.world.z + 1100.0) / 2400.0), 0.0).x;
  let c = vec3f(1.25, 1.25, 1.24) * room(N, 1.5) * (0.55 + 0.45 * smoothstep(-0.8, 0.5, N.y)) + room(reflect(-E, N), 20.0) * 0.04;
  return finish(c * shadow * pool(v.world), v.pos.xy);
}`;

// Shadow of the clock on the backdrop: once, 2048 directions per point (half of them towards the window), share of the light that gets past the box.
const ROOM = 1024, KEY = 1024, DIRS = ROOM + KEY, LM = 384;
const coveWGSL = common + /* wgsl */`
@group(0) @binding(0) var<storage, read> dirs: array<vec4f, ${DIRS}>;
@group(0) @binding(1) var outTex: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) g: vec3u) {
  let uv = (vec2f(g.xy) + 0.5) / ${f(LM)}; let s = uv.y * 2400.0 - 1100.0; let WALL = ${f(COVE.wall)}; let RR = ${f(COVE.r)};
  let flatEnd = -(WALL + RR); let arc = RR * 1.5707963; var y = 0.0; var z = -s; var N = vec3f(0.0, 1.0, 0.0);
  if (s > flatEnd + arc) { y = RR + s - flatEnd - arc; z = WALL; N = vec3f(0.0, 0.0, 1.0); }
  else if (s > flatEnd) { let a = (s - flatEnd) / RR; y = RR - RR * cos(a); z = WALL + RR - RR * sin(a); N = vec3f(0.0, cos(a), sin(a)); }
  let o = toClockDir(vec3f(uv.x * 2400.0 - 1200.0, y + 0.02 - CY, z)); var all = 0.0; var got = 0.0;
  for (var i = 0; i < ${DIRS}; i++) {
    let D = dirs[i]; let w = D.w * max(dot(N, D.xyz), 0.0); let d = toClockDir(D.xyz); all += w;
    let lo = (vec3f(-SIZE * 0.5, -SIZE * 0.5, -DEPTH) - o) / d; let hi = (vec3f(SIZE * 0.5, SIZE * 0.5, 0.0) - o) / d;
    let a = min(lo, hi); let b = max(lo, hi); let t0 = max(max(a.x, a.y), a.z); let t1 = min(min(b.x, b.y), b.z);
    if (!(t1 > max(t0, 0.0))) { got += w; } else { got += w * 0.10; }
  }
  textureStore(outTex, g.xy, vec4f(got / all, 0.0, 0.0, 1.0));
}`;

export function createRenderer(device, context, format, height, light) {
  const U = GPUBufferUsage, T = GPUTextureUsage;
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  // shadow of the clock, computed once
  const dirs = new Float32Array(DIRS * 4);
  const grey = L => (L[0] + L[1] + L[2]) / 3, golden = Math.PI * (3 - Math.sqrt(5)), key = LIGHT.lobes[0], m = unit(key.dir);
  const e1 = unit([m[2], 0, -m[0]]), e2 = [m[1] * e1[2], m[2] * e1[0] - m[0] * e1[2], -m[1] * e1[0]];
  for (let i = 0; i < KEY; i++) {                                    // equal shares of the window's light
    const c = Math.max(-1, 1 + Math.log(1 - (i + 0.5) / KEY) / key.sharp), s = Math.sqrt(1 - c * c), a = i * golden, x = s * Math.cos(a), y = s * Math.sin(a);
    dirs.set([0, 1, 2].map(k => m[k] * c + e1[k] * x + e2[k] * y), 4 * i); dirs[4 * i + 3] = grey(key.rgb) * 2 * Math.PI / key.sharp / KEY;
  }
  for (let i = 0; i < ROOM; i++) {
    const z = 1 - 2 * (i + 0.5) / ROOM, a = i * golden, r = Math.sqrt(1 - z * z), d = [r * Math.cos(a), z, r * Math.sin(a)], L = radiance(d, LIGHT.lobes.slice(1));
    dirs.set([...d, grey(L) * 4 * Math.PI / ROOM], 4 * (KEY + i));
  }
  const db = device.createBuffer({ size: dirs.byteLength, usage: U.STORAGE | U.COPY_DST }); device.queue.writeBuffer(db, 0, dirs);
  const cove = device.createTexture({ size: [LM, LM], format: 'rgba16float', usage: T.STORAGE_BINDING | T.TEXTURE_BINDING });
  {
    const p = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: coveWGSL }) } }), e = device.createCommandEncoder(), c = e.beginComputePass();
    c.setPipeline(p); c.setBindGroup(0, device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: db } }, { binding: 1, resource: cove.createView() }] }));
    c.dispatchWorkgroups(LM / 8, LM / 8); c.end(); device.queue.submit([e.finish()]);
  }
  const module = device.createShaderModule({ code: scene });
  const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, tex = {};
  const layout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }, { binding: 1, visibility: VF, sampler: {} }, ...[2, 3, 4].map(binding => ({ binding, visibility: VF, texture: tex }))] });
  const pl = device.createPipelineLayout({ bindGroupLayouts: [layout] });
  const full = [{ arrayStride: 28, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }, { shaderLocation: 2, offset: 24, format: 'float32' }] }];
  const flat = [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] }];
  const make = (vs, fs, buffers) => device.createRenderPipeline({ layout: pl, vertex: { module, entryPoint: vs, buffers }, fragment: { module, entryPoint: fs, targets: [{ format }] },
    primitive: { topology: 'triangle-list' }, depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' }, multisample: { count: 4 } });
  const mesh = m => { const g = (d, usage) => { const b = device.createBuffer({ size: d.byteLength, usage: usage | U.COPY_DST }); device.queue.writeBuffer(b, 0, d); return b; }; return { v: g(m.v, U.VERTEX), i: g(m.idx, U.INDEX), n: m.idx.length }; };
  const quad = (z, s, n) => ({ v: new Float32Array([[-s, -s], [s, -s], [-s, s], [s, s]].flatMap(([x, y]) => [x, y, z, 0, 0, n, 0])), idx: new Uint32Array([0, 1, 2, 2, 1, 3]) });
  const parts = [
    [make('worldV', 'coveF', full), mesh(coveMesh())], [make('worldV', 'cableF', full), mesh(cableMesh())], [make('clockV', 'frameF', full), mesh(frameMesh())],
    [make('clockV', 'darkF', full), mesh(quad(-7.8, FACE.size / 2 - 1, 1))], [make('clockV', 'darkF', full), mesh(quad(-FACE.depth + 1, FACE.size / 2 - 1, -1))],
    [make('sheetV', 'sheetF', flat), mesh(sheetMesh())],
  ];
  const ub = device.createBuffer({ size: 128, usage: U.UNIFORM | U.COPY_DST }), data = new Float32Array(32);
  const bind = device.createBindGroup({ layout, entries: [{ buffer: ub }, sampler, height.createView(), light.lit.createView(), cove.createView()].map((resource, binding) => ({ binding, resource })) });
  let msaa, depth, W = 0, H = 0;
  return {
    encode(enc, cam, albedo) {
      const target = context.getCurrentTexture();
      if (target.width !== W || target.height !== H) {
        msaa?.destroy(); depth?.destroy(); W = target.width; H = target.height;
        msaa = device.createTexture({ size: [W, H], format, sampleCount: 4, usage: T.RENDER_ATTACHMENT }); depth = device.createTexture({ size: [W, H], format: 'depth32float', sampleCount: 4, usage: T.RENDER_ATTACHMENT });
      }
      data.set(cam.matrix(W / H), 0); data.set([...cam.eye(W / H), 1], 16); data.set([...albedo, 0], 20); data.set([...light.flat, 0], 24); data.set([W, H, 1.0, 0], 28);
      device.queue.writeBuffer(ub, 0, data);
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: msaa.createView(), resolveTarget: target.createView(), loadOp: 'clear', storeOp: 'discard', clearValue: [0.8, 0.8, 0.8, 1] }],
        depthStencilAttachment: { view: depth.createView(), depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'discard' } });
      pass.setBindGroup(0, bind);
      for (const [p, m] of parts) { pass.setPipeline(p); pass.setVertexBuffer(0, m.v); pass.setIndexBuffer(m.i, 'uint32'); pass.drawIndexed(m.n); }
      pass.end();
    },
  };
}
