// Water in a sheet of paper, on the GPU. One texel is 1000/rows world units. State, per texel:
//   r: water held   g: dissolved size and dirt, carried by the water   b: what has been left behind (rings)
//   a: slow, spread-out memory of damp, which the sheet cockles by
// Water wicks from fuller to emptier texels only while above what the fibres cling to (HOLD), faster along fibres,
// so a wet patch has an edge. It dries fastest at that edge, which draws water and stain outward: a faint ring.
import { program, target, use, full, FULL } from './gl.js';

const STEP_FS = `
in vec2 uv; out vec4 o; uniform sampler2D S, fibre; uniform float dry, fade, evap;
const float HOLD = 0.42;
float head(float s) { return max(s - HOLD, 0.0) + 1.6 * max(s - 1.0, 0.0); }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy), n = textureSize(S, 0);
  vec4 c = texelFetch(S, p, 0);
  float perm = texelFetch(fibre, p, 0).r;
  float s = c.r, g = c.g, edge = 0.0, damp = 0.0;
  for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) {
    if (i == 0 && j == 0) continue;
    ivec2 q = clamp(p + ivec2(i, j), ivec2(0), n - 1);
    vec4 m = texelFetch(S, q, 0);
    float w = (i == 0 || j == 0) ? 1.0 : 0.5;
    float k = 0.5 * (perm + texelFetch(fibre, q, 0).r);
    float f = 0.055 * w * k * k * (head(m.r) - head(c.r));        // into this texel; the neighbour takes the same away
    s += f;
    g += f * (f > 0.0 ? m.g / max(m.r, 0.05) : c.g / max(c.r, 0.05));
    edge += w * (1.0 - smoothstep(0.05, 0.3, m.r));
    damp += texelFetch(S, clamp(p + 4 * ivec2(i, j), ivec2(0), n - 1), 0).a;
  }
  edge /= 6.0;
  s = max(s - evap * (dry + 14.0 * dry * edge + 0.00012), 0.0);
  g = max(g, 0.0);
  // stain settles where the water has nearly gone, and along a drying edge
  float settle = g * clamp(0.018 * (1.0 - smoothstep(0.05, 0.3, s)) + 0.06 * edge * edge * step(0.05, s), 0.0, 1.0);
  float a = mix(c.a, damp / 8.0, 0.12);
  a += (min(c.r, 1.0) - a) * 0.004;
  // what is left dissolved in a dry texel is too little to see
  o = vec4(s, (g - settle) * (s > 0.02 ? 1.0 : 0.97), min(c.b * fade + settle, 1.5), a);
}`;

// a drop giving its water to the sheet: a ragged disc
const DROP_VS = `
layout(location=0) in vec4 a; layout(location=1) in float phase; uniform vec2 world; out vec2 q; flat out vec2 v;
void main() { q = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * 1.3; v = vec2(a.w, phase);
  vec2 p = a.xy + q * a.z; gl_Position = vec4(p.x / world.x * 2.0 - 1.0, 1.0 - p.y / world.y * 2.0, 0, 1); }`;
const DROP_FS = `
in vec2 q; flat in vec2 v; out vec4 o;
void main() {
  float t = atan(q.y, q.x), r = length(q) * (1.0 + 0.11 * sin(3.0 * t + v.y) + 0.07 * sin(5.0 * t + v.y * 2.7));
  float w = v.x * (1.0 - smoothstep(0.55, 1.0, r));
  if (w <= 0.0) discard;
  o = vec4(w, w * 0.16, 0, 0);
}`;

export const MAXD = 900;

export function createPaperSim(gl, W, H, rows, fibreData) {
  const w = Math.round(rows * W / H), h = rows;
  const step = program(gl, FULL, STEP_FS), drop = program(gl, DROP_VS, DROP_FS);
  let a = target(gl, w, h), b = target(gl, w, h);
  const fibre = target(gl, w, h, gl.RGBA8);
  gl.bindTexture(gl.TEXTURE_2D, fibre.tex);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, fibreData(w, h));
  const vao = gl.createVertexArray(), vbo = gl.createBuffer(), empty = gl.createVertexArray();
  gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, MAXD * 20, gl.DYNAMIC_DRAW);
  for (const [i, size, at] of [[0, 4, 0], [1, 1, 16]]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, size, gl.FLOAT, false, 20, at); gl.vertexAttribDivisor(i, 1); }
  return {
    w, h,
    get tex() { return a.tex; },
    // drops: x y radius amount phase, `count` of them
    step(drops, count, dry, evap, fade = 1) {
      gl.disable(gl.BLEND);
      gl.bindVertexArray(empty);
      use(gl, step, b, { S: a.tex, fibre: fibre.tex }, { dry, evap, fade }); full(gl);
      [a, b] = [b, a];
      if (!count) return;
      gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE);
      gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferSubData(gl.ARRAY_BUFFER, 0, drops, 0, count * 5);
      use(gl, drop, a, {}, { world: [W, H] }); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      gl.disable(gl.BLEND);
    },
    stats() {
      const px = new Float32Array(w * h * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, a.fbo); gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, px);
      let water = 0, stain = 0, left = 0, max = 0, wet = 0, bad = 0;
      for (let i = 0; i < px.length; i += 4) {
        if (!Number.isFinite(px[i] + px[i + 1] + px[i + 2] + px[i + 3])) bad++;
        water += px[i]; stain += px[i + 1]; left += px[i + 2]; max = Math.max(max, px[i]); if (px[i] > 0.15) wet++;
      }
      const n = w * h;
      return { water: +(water / n).toFixed(4), wet: +(wet / n).toFixed(4), max: +max.toFixed(2), dissolved: +(stain / n).toFixed(5), rings: +(left / n).toFixed(4), bad };
    },
    free() { a.free(); b.free(); fibre.free(); gl.deleteBuffer(vbo); gl.deleteVertexArray(vao); gl.deleteVertexArray(empty); },
  };
}
