// Light reaching the sheet. For every point in a groove the sky is cut into directions; each one either sees the room or
// is blocked by the sheet itself. Soft shadows and ambient occlusion are the same sum. Fixed directions, so no noise.
import { GRID, LIGHT, LEAN } from './config.js';

const AZ = 32, EL = 8;
const norm = v => { const l = Math.hypot(...v); return v.map(x => x / l); };
const mix = (a, b, t) => a + (b - a) * t;
export function radiance(d, lobes = LIGHT.lobes) {
  const t = Math.min(1, Math.max(0, d[1] * 0.5 + 0.5)), s = t * t * (3 - 2 * t);
  return [0, 1, 2].map(k => mix(LIGHT.down[k], LIGHT.up[k], s) + lobes.reduce((a, l) => {
    const m = norm(l.dir); return a + l.rgb[k] * Math.exp(l.sharp * (d[0] * m[0] + d[1] * m[1] + d[2] * m[2] - 1)); }, 0));
}
const C = Math.cos(LEAN), S = Math.sin(LEAN);
export const toWorld = ([x, y, z]) => [x, y * C + z * S, -y * S + z * C];   // clock leans back: its top goes away from us

/** Directions over the sheet: slope vector, sine of elevation, and radiance x cosine x solid angle. */
function directions() {
  const dirs = new Float32Array(AZ * EL * 4), total = [0, 0, 0];
  for (let a = 0; a < AZ; a++) for (let e = 0; e < EL; e++) {
    const sub = [0, 0, 0], N = 8;                                   // average over the bin
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      const s2 = (e + (i + 0.5) / N) / EL, sin = Math.sqrt(s2), cos = Math.sqrt(1 - s2), az = 2 * Math.PI * (a + (j + 0.5) / N) / AZ;
      radiance(toWorld([Math.cos(az) * cos, Math.sin(az) * cos, sin])).forEach((L, k) => sub[k] += L / N / N);
    }
    // equal steps of sin^2 are equal shares of the cosine-weighted hemisphere
    for (let k = 0; k < 3; k++) { dirs[4 * (a * EL + e) + k] = sub[k] * Math.PI / (AZ * EL); total[k] += sub[k] * Math.PI / (AZ * EL); }
    dirs[4 * (a * EL + e) + 3] = Math.sqrt((e + 0.5) / EL);
  }
  return { dirs, total };
}

const wgsl = /* wgsl */`
const NX = ${GRID.nx}; const NY = ${GRID.ny}; const H = ${GRID.h}; const AZ = ${AZ}; const EL = ${EL};
struct U { flatE: vec4f, albedo: vec4f };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> dirs: array<vec4f, ${AZ * EL}>;
@group(0) @binding(2) var tex: texture_2d<f32>;
@group(0) @binding(3) var smp: sampler;
@group(0) @binding(4) var outTex: texture_storage_2d<rgba16float, write>;
fn at(p: vec2f) -> f32 { return textureSampleLevel(tex, smp, (p + 0.5) / vec2f(f32(NX), f32(NY)), 0.0).x; }
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) g: vec3u) {
  let p = vec2f(g.xy); let d0 = at(p);
  let slope = vec2f(at(p + vec2f(1.0, 0.0)) - at(p - vec2f(1.0, 0.0)), at(p + vec2f(0.0, 1.0)) - at(p - vec2f(0.0, 1.0))) / (2.0 * H);
  if (d0 < 0.002 && dot(slope, slope) < 1e-6) { textureStore(outTex, g.xy, vec4f(u.flatE.rgb, 1.0)); return; }
  // depth grows into the clock and rows run downwards; in the sheet's own axes x right, y up, z out:
  let n = normalize(vec3f(slope.x, -slope.y, 1.0));
  var E = vec3f(0.0); var open = 0.0;
  var reach = array<f32, 13>(1.0, 2.0, 3.0, 4.5, 6.5, 9.0, 12.0, 16.0, 21.0, 27.0, 35.0, 46.0, 60.0);
  for (var a = 0; a < AZ; a++) {
    let az = 6.2831853 * (f32(a) + 0.5) / f32(AZ); let dir = vec2f(cos(az), sin(az));
    var t = 0.0;
    for (var k = 0; k < 13; k++) { let r = reach[k]; t = max(t, (d0 - at(p + vec2f(dir.x, -dir.y) * r)) / (r * H)); }
    let hs = t / sqrt(1.0 + t * t);                               // sine of the horizon
    for (var e = 0; e < EL; e++) {
      let D = dirs[a * EL + e]; let s = D.w; let w = vec3f(dir * sqrt(1.0 - s * s), s);
      let vis = smoothstep(-0.09, 0.09, s - hs); let c = max(dot(n, w), 0.0) / s;     // the table already holds the flat cosine
      E += D.rgb * vis * c; open += vis * c;
    }
  }
  open = min(open / f32(AZ * EL), 1.0);
  E += (1.0 - open) * u.albedo.rgb * mix(u.flatE.rgb, E, 0.6) * 1.1;                  // what the opposite wall sends back
  textureStore(outTex, g.xy, vec4f(E, open));
}`;

export function createLight(device, height) {
  const { dirs, total } = directions(), U = GPUBufferUsage;
  const db = device.createBuffer({ size: dirs.byteLength, usage: U.STORAGE | U.COPY_DST }), ub = device.createBuffer({ size: 32, usage: U.UNIFORM | U.COPY_DST });
  device.queue.writeBuffer(db, 0, dirs);
  const lit = device.createTexture({ size: [GRID.nx, GRID.ny], format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
  const pipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: wgsl }) } });
  const bind = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ buffer: ub }, { buffer: db }, height.createView(),
    device.createSampler({ magFilter: 'linear', minFilter: 'linear' }), lit.createView()].map((resource, binding) => ({ binding, resource })) });
  return {
    lit, flat: total,
    encode(enc, albedo) {
      device.queue.writeBuffer(ub, 0, new Float32Array([...total, 0, ...albedo, 0]));
      const p = enc.beginComputePass(); p.setPipeline(pipe); p.setBindGroup(0, bind); p.dispatchWorkgroups(GRID.nx / 8, GRID.ny / 8); p.end();
    },
  };
}
