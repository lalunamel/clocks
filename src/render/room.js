// The room the clock stands in, which is what the glossy fluid, the glass and the frame mirror. Drawn once at start-up into
// an HDR cube map; each mip level is the one above it under a Gaussian about a texel wide, so a sample from a coarse level is
// a blur, not an alias. All of it is procedural. See SPEC.md, "The room".

const SIZE = 256, LEVELS = 7;           // texels along a cube face at level 0 (2/SIZE rad at its middle)

// direction through texel `id` of cube face f (the order and orientation WebGPU samples them in)
const faceWGSL = /* wgsl */`
fn faceDir(uv: vec2f, f: u32) -> vec3f {
  let u = uv.x * 2.0 - 1.0; let v = uv.y * 2.0 - 1.0;
  var d = array<vec3f, 6>(vec3f(1.0, -v, -u), vec3f(-1.0, -v, u), vec3f(u, 1.0, v), vec3f(u, -1.0, -v), vec3f(u, -v, 1.0), vec3f(-u, -v, -1.0));
  return normalize(d[f]);
}
`;

// Metres from the clock: x right, y up, z out of the wall into the room. Light comes from above and the left, as the shadows
// on the back panel have it: the tall window in the facing wall (to the viewer's left), a narrow one in the left wall and a
// light cove in the ceiling. A warm lamp stands on the right.
const roomWGSL = faceWGSL + /* wgsl */`
const LO = vec3f(-2.4, -1.25, -0.15); const HI = vec3f(2.8, 1.35, 3.2);

// coverage of a rectangle with rounded corners r, its edge spread over +-soft
fn rect(p: vec2f, lo: vec2f, hi: vec2f, r: f32, soft: f32) -> f32 {
  let q = abs(p - 0.5 * (lo + hi)) - 0.5 * (hi - lo) + r;
  let d = length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r;
  return 1.0 - smoothstep(-soft, soft, d);
}
fn glow(p: vec2f, c: vec2f, r: vec2f) -> f32 { let q = (p - c) / r; return exp(-dot(q, q)); }

// the wall behind the viewer: tall window with a sheer curtain, doorway, a picture and a sofa. p = (x, y)
fn facing(p: vec2f) -> vec3f {
  var c = mix(vec3f(0.030, 0.025, 0.021), vec3f(0.070, 0.062, 0.054), smoothstep(-1.0, 1.1, p.y));
  c += vec3f(0.11, 0.11, 0.11) * glow(p, vec2f(-1.3, 0.5), vec2f(1.1, 1.1));          // daylight round the window
  c += vec3f(0.060, 0.036, 0.018) * glow(p, vec2f(2.8, 0.3), vec2f(1.0, 0.8));        // the lamp's light

  // window: reveal, sky (brightest at the top), the darker outside below, glazing bars
  let lo = vec2f(-2.05, -0.45); let hi = vec2f(-0.68, 1.26);
  c = mix(c, vec3f(0.20, 0.19, 0.175), rect(p, lo - 0.09, hi + 0.09, 0.03, 0.02));
  var sky = mix(vec3f(2.3, 2.45, 2.6), vec3f(7.2, 7.4, 7.8), smoothstep(-0.1, 1.15, p.y));
  let outside = -0.02 + 0.07 * sin(p.x * 5.3 + 1.0) + 0.05 * sin(p.x * 11.0);
  sky = mix(vec3f(0.55, 0.60, 0.45), sky, smoothstep(outside - 0.09, outside + 0.09, p.y));
  let bars = min(smoothstep(0.028, 0.055, abs(p.x + 1.36)), min(smoothstep(0.025, 0.05, abs(p.y - 0.12)), smoothstep(0.025, 0.05, abs(p.y - 0.69))));
  c = mix(c, mix(vec3f(0.75, 0.73, 0.70), sky, bars), rect(p, lo, hi, 0.02, 0.015));
  // curtain gathered at the outer side, the daylight coming through its folds
  let edge = -1.66 + 0.05 * sin(p.y * 2.3);
  let fold = 0.72 + 0.28 * sin((p.x - edge) * 36.0 + 0.6 * sin(p.y * 1.7));
  let cur = (1.0 - smoothstep(edge - 0.05, edge + 0.05, p.x)) * rect(p, vec2f(-2.2, -1.1), vec2f(-1.4, 1.34), 0.04, 0.03);
  c = mix(c, vec3f(1.5, 1.42, 1.28) * fold * (0.35 + 0.65 * smoothstep(-0.7, 0.9, p.y)), cur);

  // doorway into a lit hall
  c = mix(c, vec3f(0.20, 0.175, 0.15), rect(p, vec2f(1.30, -1.4), vec2f(2.22, 0.93), 0.01, 0.02));
  let door = rect(p, vec2f(1.38, -1.4), vec2f(2.14, 0.85), 0.01, 0.015);
  var hall = vec3f(0.007, 0.006, 0.005) + vec3f(0.42, 0.27, 0.13) * rect(p, vec2f(1.84, -0.9), vec2f(2.14, 0.62), 0.05, 0.12);
  c = mix(c, hall, door);
  // picture
  c = mix(c, vec3f(0.012, 0.010, 0.009), rect(p, vec2f(-0.22, 0.12), vec2f(0.78, 0.80), 0.01, 0.015));
  var art = mix(vec3f(0.14, 0.13, 0.115), vec3f(0.05, 0.075, 0.09), rect(p, vec2f(-0.05, 0.25), vec2f(0.36, 0.64), 0.2, 0.05));
  art = mix(art, vec3f(0.17, 0.09, 0.045), glow(p, vec2f(0.45, 0.35), vec2f(0.16, 0.13)));
  c = mix(c, art, rect(p, vec2f(-0.17, 0.17), vec2f(0.73, 0.75), 0.01, 0.015));
  // sofa, lit from above and from the window
  let lit = 0.5 + 0.9 * smoothstep(-0.9, -0.4, p.y) + 0.5 * glow(p, vec2f(-0.6, -0.5), vec2f(0.6, 0.6));
  var sofa = rect(p, vec2f(-0.62, -1.02), vec2f(1.05, -0.42), 0.16, 0.035);
  c = mix(c, vec3f(0.021, 0.019, 0.019) * lit, sofa);
  c = mix(c, vec3f(0.040, 0.032, 0.028) * lit, rect(p, vec2f(-0.42, -0.83), vec2f(0.18, -0.55), 0.12, 0.04));
  c = mix(c, vec3f(0.012, 0.011, 0.011) * lit, rect(p, vec2f(-0.80, -1.19), vec2f(1.22, -0.80), 0.13, 0.035));
  return c;
}
// p = (z, y): a narrow tall window near the clock's wall, a low cabinet, a plant
fn leftWall(p: vec2f) -> vec3f {
  var c = mix(vec3f(0.032, 0.028, 0.025), vec3f(0.080, 0.074, 0.068), smoothstep(-1.0, 1.1, p.y));
  c += vec3f(0.10, 0.105, 0.11) * glow(p, vec2f(0.9, 0.4), vec2f(1.0, 1.0));
  c = mix(c, vec3f(0.18, 0.175, 0.165), rect(p, vec2f(0.52, -0.62), vec2f(1.16, 1.16), 0.03, 0.02));
  var sky = mix(vec3f(1.4, 1.55, 1.6), vec3f(4.2, 4.5, 5.0), smoothstep(-0.3, 1.0, p.y));
  sky *= smoothstep(0.02, 0.045, abs(p.y - 0.28)) * 0.85 + 0.15;
  c = mix(c, sky, rect(p, vec2f(0.60, -0.55), vec2f(1.08, 1.08), 0.02, 0.02));
  c = mix(c, vec3f(0.014, 0.010, 0.008), rect(p, vec2f(1.45, -1.4), vec2f(2.7, -0.52), 0.04, 0.03));
  c = mix(c, vec3f(0.11, 0.09, 0.07), rect(p, vec2f(1.45, -0.56), vec2f(2.7, -0.52), 0.01, 0.02));
  let leaf = max(glow(p, vec2f(1.85, -0.18), vec2f(0.24, 0.30)), glow(p, vec2f(2.08, 0.08), vec2f(0.17, 0.24)));
  c = mix(c, vec3f(0.012, 0.022, 0.011), smoothstep(0.25, 0.6, leaf));
  return c;
}
// p = (z, y): the floor lamp with its tall shade, shelves
fn rightWall(p: vec2f) -> vec3f {
  var c = mix(vec3f(0.024, 0.020, 0.017), vec3f(0.055, 0.047, 0.040), smoothstep(-1.0, 1.1, p.y));
  c += vec3f(0.22, 0.12, 0.05) * glow(p, vec2f(1.15, 0.3), vec2f(0.65, 0.8));
  c = mix(c, vec3f(0.015, 0.012, 0.010), rect(p, vec2f(1.14, -1.3), vec2f(1.20, -0.2), 0.02, 0.02));
  let t = (p.x - 1.17) / 0.17;
  let shade = vec3f(8.5, 7.1, 5.6) * (1.0 - 0.55 * t * t) * (0.55 + 0.45 * smoothstep(-0.25, 0.6, p.y));
  c = mix(c, shade, rect(p, vec2f(0.96, -0.34), vec2f(1.38, 0.74), 0.11, 0.03));
  c = mix(c, vec3f(0.014, 0.012, 0.010), rect(p, vec2f(1.9, -1.4), vec2f(2.75, 0.75), 0.02, 0.025));
  for (var k = 0; k < 3; k++) {
    let y = -0.75 + 0.45 * f32(k);
    c = mix(c, vec3f(0.075, 0.055, 0.038), rect(p, vec2f(1.94, y), vec2f(2.71, y + 0.035), 0.01, 0.02));
    let books = 0.5 + 0.5 * sin(p.x * 61.0 + f32(k) * 2.0) * sin(p.x * 23.0);
    c = mix(c, mix(vec3f(0.030, 0.014, 0.010), vec3f(0.060, 0.052, 0.038), books), rect(p, vec2f(2.0, y + 0.035), vec2f(2.45 + 0.1 * f32(k), y + 0.26), 0.01, 0.025));
  }
  return c;
}
// p = (x, z): the cove, a soft-edged light slot, hot along the edge nearest the clock's wall
fn ceilingAt(p: vec2f) -> vec3f {
  var c = vec3f(0.085, 0.080, 0.072) + vec3f(0.10, 0.10, 0.10) * glow(p, vec2f(-1.2, 1.6), vec2f(1.6, 1.6));
  c += vec3f(0.55, 0.52, 0.47) * glow(p, vec2f(-0.15, 0.95), vec2f(1.5, 0.65));
  let slot = rect(p, vec2f(-1.45, 0.52), vec2f(1.20, 1.50), 0.36, 0.09);
  let light = vec3f(10.0, 9.7, 9.3) * (1.0 - 0.72 * smoothstep(0.7, 1.55, p.y)) * (1.0 - 0.3 * smoothstep(0.0, 1.3, abs(p.x + 0.3)));
  return mix(c, light, slot);
}
// p = (x, z): boards, a rug, the window's light lying on them
fn floorAt(p: vec2f) -> vec3f {
  let board = p.x / 0.19; let k = floor(board);
  let tone = 0.82 + 0.36 * fract(sin(k * 91.7) * 437.5);
  let seam = smoothstep(0.0, 0.07, min(board - k, k + 1.0 - board));
  var c = vec3f(0.062, 0.038, 0.022) * tone * (0.55 + 0.45 * seam);
  let rug = rect(p, vec2f(-1.15, 0.55), vec2f(1.25, 2.3), 0.04, 0.025);
  var weave = vec3f(0.105, 0.092, 0.076) * (1.0 - 0.35 * rect(p, vec2f(-0.98, 0.72), vec2f(1.08, 2.13), 0.02, 0.03));
  weave += vec3f(0.035, 0.030, 0.024) * rect(p, vec2f(-0.82, 0.88), vec2f(0.92, 1.97), 0.02, 0.03);
  c = mix(c, weave, rug);
  // low table on the rug
  c = mix(c, vec3f(0.010, 0.008, 0.007), rect(p, vec2f(-0.15, 1.45), vec2f(0.75, 1.95), 0.2, 0.06));
  // daylight from the window, barred
  let q = vec2f(p.x - (p.y - 2.3) * 0.45, p.y);
  let patch_ = rect(q, vec2f(-1.75, 1.55), vec2f(-0.75, 2.85), 0.05, 0.12) * smoothstep(0.02, 0.1, abs(q.x + 1.25));
  return c * (1.0 + 4.5 * patch_ + 1.2 * glow(p, vec2f(-1.3, 2.4), vec2f(1.2, 1.2)));
}

fn room(d: vec3f) -> vec3f {
  // where the ray from the clock leaves the room
  let far = select(LO, HI, d > vec3f(0.0));
  let ts = far / select(d, vec3f(1e-6), abs(d) < vec3f(1e-6));
  let t = min(ts.x, min(ts.y, ts.z));
  let p = d * t;
  var c: vec3f;
  if (t == ts.y) { c = vec3f(0.0); if (d.y > 0.0) { c = ceilingAt(p.xz); } else { c = floorAt(p.xz); } }
  else if (t == ts.x) { if (d.x < 0.0) { c = leftWall(p.zy); } else { c = rightWall(p.zy); } }
  else if (d.z > 0.0) { c = facing(p.xy); }
  else {   // the wall the clock hangs on: plain, lit from above
    c = vec3f(0.070, 0.064, 0.056) * (0.6 + 0.6 * smoothstep(-0.8, 1.0, p.y));
  }
  // corners gather shade
  var g = min(p - LO, HI - p);
  if (t == ts.x) { g.x = 9.0; } else if (t == ts.y) { g.y = 9.0; } else { g.z = 9.0; }
  c *= 0.62 + 0.38 * smoothstep(0.0, 0.55, min(g.x, min(g.y, g.z)));
  // the daylight that fills the near side of the room: a broad sheen on the faces the fluid turns to the viewer
  c += vec3f(1.35, 1.31, 1.26) * pow(max(dot(d, normalize(vec3f(-0.55, 0.60, 0.58))), 0.0), 5.0);
  return c;
}
@group(0) @binding(0) var dst: texture_storage_2d_array<rgba16float, write>;
@compute @workgroup_size(8, 8)
fn draw(@builtin(global_invocation_id) id: vec3u) {
  let size = f32(textureDimensions(dst).x);
  var c = vec3f(0.0);
  for (var j = 0; j < 2; j++) { for (var i = 0; i < 2; i++) {
    c += room(faceDir((vec2f(id.xy) + vec2f(0.25) + 0.5 * vec2f(f32(i), f32(j))) / size, id.z));
  } }
  textureStore(dst, id.xy, id.z, vec4f(c * 0.25, 1.0));
}
`;

// one level from the one above, in direction space, so there is nothing to see at the edges of the faces
const filterWGSL = faceWGSL + /* wgsl */`
@group(0) @binding(0) var dst: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(1) var src: texture_cube<f32>;
@group(0) @binding(2) var smp: sampler;
@compute @workgroup_size(8, 8)
fn blur(@builtin(global_invocation_id) id: vec3u) {
  let size = f32(textureDimensions(dst).x);
  let d = faceDir((vec2f(id.xy) + 0.5) / size, id.z);
  let a = normalize(cross(d, select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(d.y) > 0.9)));
  let b = cross(d, a);
  let step_ = 1.0 / size;       // half a texel of this level
  var c = vec3f(0.0); var sum = 0.0;
  for (var j = -2; j <= 2; j++) { for (var i = -2; i <= 2; i++) {
    let w = exp(-f32(i * i + j * j) / 2.0);
    c += w * textureSampleLevel(src, smp, d + (a * f32(i) + b * f32(j)) * step_, 0.0).rgb; sum += w;
  } }
  textureStore(dst, id.xy, id.z, vec4f(c / sum, 1.0));
}
`;

/** Draws the room. Returns {texture, view (a cube), sampler}. */
export async function createRoom(device) {
  const texture = device.createTexture({ size: [SIZE, SIZE, 6], format: 'rgba16float', mipLevelCount: LEVELS,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING });
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: 4 });
  const pipeline = (code, entryPoint) => device.createComputePipelineAsync({ layout: 'auto', compute: { module: device.createShaderModule({ code }), entryPoint } });
  const [drawP, blurP] = await Promise.all([pipeline(roomWGSL, 'draw'), pipeline(filterWGSL, 'blur')]);
  const level = (k, dimension) => texture.createView({ dimension, baseMipLevel: k, mipLevelCount: 1 });
  const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass();
  for (let k = 0; k < LEVELS; k++) {
    const p = k ? blurP : drawP, entries = [{ binding: 0, resource: level(k, '2d-array') }];
    if (k) entries.push({ binding: 1, resource: level(k - 1, 'cube') }, { binding: 2, resource: sampler });
    pass.setPipeline(p); pass.setBindGroup(0, device.createBindGroup({ layout: p.getBindGroupLayout(0), entries }));
    pass.dispatchWorkgroups(Math.ceil((SIZE >> k) / 8), Math.ceil((SIZE >> k) / 8), 6);
  }
  pass.end(); device.queue.submit([encoder.finish()]);
  return { texture, view: texture.createView({ dimension: 'cube' }), sampler };
}
