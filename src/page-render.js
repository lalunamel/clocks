// The picture of the sheet: a warm paper lying on a dark table. Wet paper is darker and lets a little of the table
// through; what dried water left behind shows as faint warm lines; the sheet cockles where it was damp.
import { program, target, use, full, FULL } from './gl.js';

const NOISE = `
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y); }
float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * noise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p; a *= 0.5; } return s; }`;

// R: the sheet's tooth (paper grain), GB: how far the fibres shift the edge of a stain
const GRAIN_FS = `${NOISE}
in vec2 uv; out vec4 o; uniform vec2 world;
float strands(vec2 p, float a, float len) { mat2 m = mat2(cos(a), sin(a), -sin(a), cos(a)); vec2 q = m * p; return noise(vec2(q.x / len, q.y / 1.7)); }
void main() {
  vec2 p = uv * world;
  float f = strands(p, 0.3, 13.0) + strands(p + 31.0, 1.5, 11.0) + strands(p + 77.0, 2.5, 15.0);
  float tooth = f / 3.0 * 0.6 + fbm(p / 3.5) * 0.4;
  vec2 shift = vec2(fbm(p / 11.0), fbm(p / 11.0 + 19.0)) - 0.47 + 0.45 * (vec2(noise(p / 3.0), noise(p / 3.0 + 7.0)) - 0.5);
  o = vec4(tooth, shift * 0.9 + 0.5, fbm(p / 160.0));
}`;

const TABLE_FS = `${NOISE}
in vec2 uv; out vec4 o; uniform vec2 world;
void main() { vec2 p = uv * world; float wood = fbm(vec2(p.x / 260.0, p.y / 14.0) + fbm(p / 190.0) * 2.0);
  o = vec4(mix(vec3(0.13, 0.095, 0.07), vec3(0.30, 0.215, 0.15), wood), 1); }`;

const SHADE_FS = `
in vec2 uv; out vec4 o; uniform sampler2D S, grain, wooden; uniform vec2 world, texel;
void main() {
  vec4 gr = texture(grain, uv);
  vec2 p = uv * world;
  vec2 m = min(p, world - p);
  float inSheet = smoothstep(-0.7, 0.7, min(m.x, m.y) - 22.0 + (gr.r - 0.5) * 2.0);
  vec3 table = texture(wooden, uv).rgb;
  float out_ = min(m.x, m.y) - 22.0;
  vec3 ground = table * (0.55 + 0.45 * smoothstep(0.0, 26.0, -out_));
  if (inSheet <= 0.0) { o = vec4(ground, 1); return; }

  vec2 at = uv + (gr.gb - 0.5) * texel * 3.6;
  vec4 c = texture(S, at);
  float s = c.r, wet = smoothstep(0.07, 0.4, s + (gr.r - 0.5) * 0.12);
  // cockle: the sheet rises in soft swells where it has been damp
  vec2 e = texel * 8.0;
  vec2 slope = vec2(texture(S, uv + vec2(e.x, 0)).a - texture(S, uv - vec2(e.x, 0)).a, texture(S, uv + vec2(0, e.y)).a - texture(S, uv - vec2(0, e.y)).a);
  float light = 1.0 + dot(slope, vec2(-0.55, 0.7)) * 0.36 + (gr.a - 0.47) * 0.07;
  vec2 te = 1.0 / vec2(textureSize(grain, 0));
  float relief = texture(grain, uv + vec2(-te.x, te.y)).r - texture(grain, uv + vec2(te.x, -te.y)).r;

  vec3 paper = vec3(0.925, 0.900, 0.842) + (gr.r - 0.5) * 0.075 - relief * 0.13;
  paper *= 1.0 - 0.07 * smoothstep(0.35, 1.3, length((uv - vec2(0.3, 0.75)) * vec2(world.x / world.y, 1.0)));
  // wet: darker, a little see-through, the fibres standing out
  vec3 soaked = paper * vec3(0.705, 0.670, 0.605) + (gr.r - 0.5) * 0.11;
  soaked = mix(soaked, table * 1.5, 0.10 + 0.05 * smoothstep(0.5, 1.1, s));
  soaked *= 1.0 - 0.10 * smoothstep(0.45, 1.0, s);
  vec3 col = mix(paper, soaked, wet);
  float ring = 1.0 - exp(-c.b * 1.7);
  // the tide line: where more was left than just beside it
  vec2 k = texel * 3.0;
  float around = (texture(S, at + vec2(k.x, 0)).b + texture(S, at - vec2(k.x, 0)).b + texture(S, at + vec2(0, k.y)).b + texture(S, at - vec2(0, k.y)).b) * 0.25;
  float line = smoothstep(0.004, 0.09, c.b - around);
  col *= mix(vec3(1.0), vec3(0.80, 0.69, 0.52), min(1.0, ring * (0.7 + 0.6 * gr.r) * 0.62 + line * 0.55));
  // water not yet soaked in stands proud and catches the light
  vec2 g = vec2(texture(S, at + vec2(texel.x * 2.0, 0)).r - texture(S, at - vec2(texel.x * 2.0, 0)).r, texture(S, at + vec2(0, texel.y * 2.0)).r - texture(S, at - vec2(0, texel.y * 2.0)).r);
  float pool = smoothstep(0.75, 1.25, s);
  col += pool * pow(max(dot(normalize(vec3(-g * 1.6, 1.0)), normalize(vec3(-0.4, 0.55, 0.73))), 0.0), 30.0) * 0.12;
  col *= light;
  o = vec4(mix(ground, col, inSheet), 1);
}`;

// drops sitting on the sheet before they sink in
const BEAD_VS = `
layout(location=0) in vec4 a; uniform vec2 world; out vec2 q; flat out float k;
void main() { q = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * 1.6; k = a.w;
  vec2 p = a.xy + q * a.z; gl_Position = vec4(p.x / world.x * 2.0 - 1.0, 1.0 - p.y / world.y * 2.0, 0, 1); }`;
const BEAD_FS = `
in vec2 q; flat in float k; out vec4 o;
void main() {
  float r = length(q), body = 1.0 - smoothstep(0.9, 1.05, r);
  vec2 n = vec2(q.x, -q.y);                                   // y up
  float toward = dot(n / max(r, 1e-3), normalize(vec2(-0.6, 0.8)));
  float shadow = (1.0 - smoothstep(0.5, 1.5, length(q - vec2(0.25, 0.32)))) * (1.0 - body) * 0.28;
  float rim = body * smoothstep(0.35, 1.0, r) * (0.22 + 0.16 * toward);
  float caustic = body * smoothstep(0.2, 0.75, r) * (1.0 - smoothstep(0.75, 0.98, r)) * max(-toward, 0.0) * 0.5;
  float glint = 1.0 - smoothstep(0.08, 0.24, length(n - vec2(-0.3, 0.4)));
  float light = caustic + glint * 0.9, dark = shadow + rim + body * 0.05;
  // premultiplied: darken what is below, add the light
  o = vec4(vec3(light) * k, clamp(dark + light * 0.3, 0.0, 1.0) * k);
}`;

export function createPaperRender(gl) {
  const tableP = program(gl, FULL, TABLE_FS), grainP = program(gl, FULL, GRAIN_FS), shade = program(gl, FULL, SHADE_FS), bead = program(gl, BEAD_VS, BEAD_FS);
  const vao = gl.createVertexArray(), vbo = gl.createBuffer(), empty = gl.createVertexArray();
  const data = new Float32Array(900 * 4);
  gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, 0); gl.vertexAttribDivisor(0, 1);
  let grain = null, table = null, world;
  return {
    resize(W, H) {
      world = [W, H];
      grain?.free(); table?.free();
      table = target(gl, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA8);
      grain = target(gl, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA8);
      gl.bindVertexArray(empty); gl.disable(gl.BLEND);
      use(gl, grainP, grain, {}, { world }); full(gl);
      use(gl, tableP, table, {}, { world }); full(gl);
    },
    draw(sim, beads) {
      gl.disable(gl.BLEND); gl.bindVertexArray(empty);
      use(gl, shade, null, { S: sim.tex, grain: grain.tex, wooden: table.tex }, { world, texel: [1 / sim.w, 1 / sim.h] }); full(gl);
      let n = 0;
      for (const b of beads) {
        const u = b.age / b.life;
        if (n + 4 <= data.length) { data[n++] = b.x; data[n++] = b.y; data[n++] = b.r * 0.8 * (1 - 0.25 * u); data[n++] = Math.min(1, b.age * 14) * (1 - u * u); }
      }
      if (!n) return;
      gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n);
      use(gl, bead, null, {}, { world }); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n / 4);
      gl.disable(gl.BLEND);
    },
  };
}
