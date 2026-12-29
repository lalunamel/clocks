// The picture of the plate. The sim's round bodies are splatted into a height field, smoothed a little (surface
// tension rounds the joins), and lit as clear water over a painted slab: refraction, rim, caustic, glints, shadows.
// All lengths are in world units (plate 1000 high); textures have y up, the world y down.
import { program, target, use, full, FULL } from './gl.js';

const SPLAT_VS = `
layout(location=0) in vec4 a; layout(location=1) in vec4 b;
uniform vec2 world; uniform float pad;
out vec2 p; flat out vec4 A; flat out vec4 B;
void main() {
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  float r = max(a.z, b.z) + pad;
  vec2 lo = min(a.xy, b.xy) - r, hi = max(a.xy, b.xy) + r;
  p = mix(lo, hi, c); A = a; B = b;
  gl_Position = vec4(p.x / world.x * 2.0 - 1.0, 1.0 - p.y / world.y * 2.0, 0, 1);
}`;
// height of a tapered capsule: a round dome across it
const SPLAT_FS = `
in vec2 p; flat in vec4 A; flat in vec4 B; out vec4 o;
void main() {
  vec2 d = B.xy - A.xy, q = p - A.xy;
  float t = clamp(dot(q, d) / max(dot(d, d), 1e-4), 0.0, 1.0);
  float r = mix(A.z, B.z, t), h = mix(A.w, B.w, t), x = length(q - d * t) / max(r, 0.01);
  if (x >= 1.0) discard;
  o = vec4(h * pow(1.0 - x * x, 0.6), 0, 0, 1);
}`;

const BLUR_FS = `
in vec2 uv; out vec4 o; uniform sampler2D src; uniform vec2 dir;
void main() {
  float s = texture(src, uv).r * 0.227;
  s += (texture(src, uv + dir * 1.385).r + texture(src, uv - dir * 1.385).r) * 0.316;
  s += (texture(src, uv + dir * 3.231).r + texture(src, uv - dir * 3.231).r) * 0.070;
  o = vec4(s, 0, 0, 1);
}`;

const NOISE = `
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y); }
float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * noise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p; a *= 0.5; } return s; }`;

// what lies under the water: a honed slate with slow clouds of colour and a fine speckle, lit from the upper left
const SLAB_FS = `${NOISE}
in vec2 uv; out vec4 o; uniform vec2 world;
void main() {
  vec2 p = uv * world;
  vec2 w = vec2(fbm(p / 340.0), fbm(p / 340.0 + 7.3));
  float m = fbm(p / 210.0 + w * 2.2), n = fbm(p / 95.0 - w * 1.5 + 3.1);
  vec3 c = mix(vec3(0.105, 0.135, 0.165), vec3(0.245, 0.285, 0.315), smoothstep(0.25, 0.8, m));
  c = mix(c, vec3(0.30, 0.255, 0.225), smoothstep(0.5, 0.82, n) * 0.55);
  c += (fbm(p / 9.0) - 0.5) * 0.05 + (noise(p / 2.2) - 0.5) * 0.028;
  c *= 1.12 - 0.34 * length((uv - vec2(0.32, 0.72)) * vec2(world.x / world.y, 1.0)) * 0.55;
  o = vec4(c, 1);
}`;

const TRAIL_VS = `
layout(location=0) in vec4 a; layout(location=1) in float r; uniform vec2 world; out vec2 p; flat out vec4 s; flat out float R;
void main() { vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1); p = mix(min(a.xy, a.zw) - r, max(a.xy, a.zw) + r, c); s = a; R = r;
  gl_Position = vec4(p.x / world.x * 2.0 - 1.0, 1.0 - p.y / world.y * 2.0, 0, 1); }`;
const TRAIL_FS = `in vec2 p; flat in vec4 s; flat in float R; out vec4 o;
void main() { vec2 d = s.zw - s.xy, q = p - s.xy; float x = length(q - d * clamp(dot(q, d) / max(dot(d, d), 1e-4), 0.0, 1.0)) / R;
  if (x > 1.0) discard; o = vec4(1.0 - x * x); }`;
const COPY_FS = `in vec2 uv; out vec4 o; uniform sampler2D src; uniform float keep; void main() { o = max(texture(src, uv) * keep - 0.0015, 0.0); }`;

const SHADE_FS = `
in vec2 uv; out vec4 o;
uniform sampler2D hi, wide, slab, trail; uniform vec2 world, texel;
const vec3 L = normalize(vec3(-0.45, 0.62, 0.64));       // upper left, toward the viewer
void main() {
  float h = texture(hi, uv).r;
  vec2 e = texel * 1.2;
  vec2 g = vec2(texture(hi, uv + vec2(e.x, 0)).r - texture(hi, uv - vec2(e.x, 0)).r,
                texture(hi, uv + vec2(0, e.y)).r - texture(hi, uv - vec2(0, e.y)).r) / (2.0 * e * world);
  float px = fwidth(uv.y) * world.y;                      // world units per pixel
  float wet = smoothstep(0.75, 0.75 + max(px * length(g), 0.25), h);

  // the dry plate: shadow of the water (away from the light) and the darkening where it touches
  vec2 away = vec2(0.62, -0.78) / world;
  float sh = texture(wide, uv - away * 9.0).r, ao = texture(wide, uv).r;
  float film = texture(trail, uv).r;
  vec2 tg = vec2(dFdx(film), dFdy(film));
  vec3 dry = texture(slab, uv - tg * 0.012).rgb;
  dry *= 1.0 - 0.42 * smoothstep(0.0, 9.0, sh) - 0.2 * smoothstep(0.0, 6.0, ao);
  dry *= 1.0 - 0.2 * film;                               // a damp trail is darker, with a faint sheen at its edge
  dry += max(dot(tg, vec2(-0.6, 0.8)), 0.0) * 0.25;
  if (wet <= 0.0) { o = vec4(dry, 1); return; }

  vec3 n = normalize(vec3(-g * 1.15, 1.0));
  float slope = 1.0 - n.z;
  // a lens on the plate: what is under it is seen magnified, more strongly toward the rim
  vec2 off = n.xy * (h * 1.35 + 3.0) / world;
  vec3 col = vec3(texture(slab, uv + off * 1.04).r, texture(slab, uv + off).g, texture(slab, uv + off * 0.96).b);
  col *= 1.14;
  col = mix(col, col * vec3(0.82, 0.98, 1.08) + vec3(0.012, 0.03, 0.045), smoothstep(2.0, 24.0, h));   // deeper water
  // the rim turns the view far aside: dark, strongest on the side toward the light
  float toward = dot(normalize(n.xy + 1e-5), normalize(L.xy));
  col *= 1.0 - smoothstep(0.12, 0.62, slope) * (0.55 + 0.25 * toward);
  // and light gathered by the dome comes out as a bright crescent on the far side
  float c = smoothstep(0.015, 0.22, slope) * (1.0 - smoothstep(0.3, 0.72, slope)) * pow(max(-toward, 0.0), 1.5);
  col += (col * 1.5 + vec3(0.10, 0.12, 0.14)) * c;
  // glints: a window up to the left, and a small one low right
  vec3 r = reflect(vec3(0, 0, -1), n);
  float sp = pow(max(dot(r, L), 0.0), 140.0) * 1.5 + pow(max(dot(r, L), 0.0), 18.0) * 0.16;
  sp += pow(max(dot(r, normalize(vec3(0.5, -0.45, 0.74))), 0.0), 220.0) * 0.45;
  float fres = 0.02 + 0.98 * pow(1.0 - n.z, 4.0);
  col += sp * vec3(1.0, 0.98, 0.95) + fres * mix(vec3(0.10, 0.13, 0.17), vec3(0.55, 0.62, 0.7), smoothstep(-0.3, 0.9, r.y));
  o = vec4(mix(dry, col, wet), 1);
}`;

const SCALE = 0.85;           // height-field pixels per canvas pixel

export function createRenderer(gl) {
  const splat = program(gl, SPLAT_VS, SPLAT_FS), blur = program(gl, FULL, BLUR_FS), slabP = program(gl, FULL, SLAB_FS),
    trailP = program(gl, TRAIL_VS, TRAIL_FS), copy = program(gl, FULL, COPY_FS), shade = program(gl, FULL, SHADE_FS);
  const data = new Float32Array(8 * 12000);
  const vao = gl.createVertexArray(), vbo = gl.createBuffer();
  gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
  for (const i of [0, 1]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, i * 16); gl.vertexAttribDivisor(i, 1); }
  const tvao = gl.createVertexArray(), tvbo = gl.createBuffer();
  gl.bindVertexArray(tvao); gl.bindBuffer(gl.ARRAY_BUFFER, tvbo); gl.bufferData(gl.ARRAY_BUFFER, 4 * 3000, gl.DYNAMIC_DRAW);
  for (const [i, size, at] of [[0, 4, 0], [1, 1, 16]]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, size, gl.FLOAT, false, 20, at); gl.vertexAttribDivisor(i, 1); }
  const empty = gl.createVertexArray();

  let T = null, world = [1600, 1000];
  function resize(W, H) {
    world = [W, H];
    T && Object.values(T).flat().forEach(t => t.free());
    const w = Math.round(gl.drawingBufferWidth * SCALE), h = Math.round(gl.drawingBufferHeight * SCALE);
    const q = () => target(gl, w >> 2, h >> 2);
    T = { raw: target(gl, w, h), tmp: target(gl, w, h), hi: target(gl, w, h), w0: q(), w1: q(),
      slab: target(gl, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA8), trail: [target(gl, w >> 1, h >> 1), target(gl, w >> 1, h >> 1)] };
    gl.bindVertexArray(empty);
    use(gl, slabP, T.slab, {}, { world }); full(gl);
  }

  function clearTrails() { if (T) for (const t of T.trail) { gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo); gl.clear(gl.COLOR_BUFFER_BIT); } }

  function draw(plate, dt) {
    const n = plate.shapes(data);
    // trails: the old ones fade, the running drops lay new film
    gl.bindVertexArray(empty); gl.disable(gl.BLEND);
    const [a, b] = T.trail;
    use(gl, copy, b, { src: a.tex }, { keep: Math.exp(-dt / 11) }); full(gl);
    T.trail = [b, a];
    gl.enable(gl.BLEND); gl.blendEquation(gl.MAX); gl.blendFunc(gl.ONE, gl.ONE);
    gl.bindVertexArray(tvao); gl.bindBuffer(gl.ARRAY_BUFFER, tvbo); gl.bufferSubData(gl.ARRAY_BUFFER, 0, plate.trails, 0, plate.trailCount * 5);
    use(gl, trailP, b, {}, { world }); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, plate.trailCount);
    // heights
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n * 8);
    use(gl, splat, T.raw, {}, { world, pad: 1 }); gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    gl.disable(gl.BLEND); gl.bindVertexArray(empty);
    const k = T.raw.h / world[1] * 1.35;       // texels per unit, so the smoothing is the same on any screen
    const pass = (src, dst, x, y) => { use(gl, blur, dst, { src: src.tex }, { dir: [x / dst.w, y / dst.h] }); full(gl); };
    pass(T.raw, T.tmp, k, 0); pass(T.tmp, T.hi, 0, k);
    pass(T.hi, T.w0, 1.6, 0); pass(T.w0, T.w1, 0, 1.6); pass(T.w1, T.w0, 1.6, 0); pass(T.w0, T.w1, 0, 1.6);
    use(gl, shade, null, { hi: T.hi.tex, wide: T.w1.tex, slab: T.slab.tex, trail: b.tex }, { world, texel: [1 / T.hi.w, 1 / T.hi.h] });
    full(gl);
  }

  return { resize, draw, clearTrails };
}
