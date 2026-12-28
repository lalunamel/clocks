// One shader. The scene is shallow (a panel, 24 round recesses, 48 flat hands), so every pixel is
// worked out directly: its ray from a long-lens camera meets the panel face, a recess wall or floor, or a hand.
// Lengths are centimetres, x right, y up, z out of the panel face, origin at the panel centre.
import { COLS, CLOCKS } from './digits.js';

export const GEOMETRY = {
  panelW: 90, panelH: 40, panelD: 3.4,
  pitch: 10, dialR: 4.775, dialDepth: 1.3,
  handHalfWidth: 0.485, handLong: 4.47, handShort: 3.91,
  longZ: -0.22, shortZ: -0.52,
  eye: 300,                  // camera distance
};

// sRGB levels, 0..255
export const EDITIONS = {
  black: { wall: 227, faceLo: 13, faceHi: 45, hand: 234, ambient: 0.2, rim: 138 },
  white: { wall: 212, faceLo: 222, faceHi: 236, hand: 22, ambient: 0.66, rim: 252 },
};

const G = GEOMETRY;
const f = x => Number.isInteger(x) ? x + '.0' : String(x);

const VERT = `#version 300 es
void main() { gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform float uScale;            // device pixels per cm on the panel face
uniform vec4 uHands[${CLOCKS}];  // per clock: unit vector of the long hand, of the short hand
uniform float uWall, uFaceLo, uFaceHi, uHand, uAmbient, uRim;
out vec4 frag;

const float PW = ${f(G.panelW / 2)}, PH = ${f(G.panelH / 2)}, PD = ${f(G.panelD)};
const float R = ${f(G.dialR)}, DEPTH = ${f(G.dialDepth)}, PITCH = ${f(G.pitch)};
const float HW = ${f(G.handHalfWidth)}, LONG = ${f(G.handLong)}, SHORT = ${f(G.handShort)};
const float ZL = ${f(G.longZ)}, ZS = ${f(G.shortZ)}, EYE = ${f(G.eye)};
const float CHAMFER = 0.13;
const vec3 L = normalize(vec3(0.74, 0.36, 0.62));   // towards the window: right and above

float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float noise(vec2 p) {
  vec2 i = floor(p), u = fract(p); u = u * u * (3.0 - 2.0 * u);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), u.x), u.y);
}
// mottling of the cast composite; faded out before it gets finer than the pixels
float grain(vec2 q, float cell) { return (noise(q / cell) - 0.5) * clamp(cell * uScale - 0.5, 0.0, 1.0); }

float lin(float s) { s /= 255.0; return s <= 0.04045 ? s / 12.92 : pow((s + 0.055) / 1.055, 2.4); }
float srgb(float l) { return l <= 0.0031308 ? l * 12.92 : 1.055 * pow(l, 1.0 / 2.4) - 0.055; }

float cover(float sd, float px) { return clamp(0.5 - sd / px, 0.0, 1.0); }

// distance to a hand from its axle: rounded at the axle, square at the tip
float handSD(vec2 p, vec2 d, float len) {
  float u = dot(p, d), v = d.x * p.y - d.y * p.x;
  if (u < 0.0) return length(vec2(u, v)) - HW;
  vec2 e = vec2(u - len, abs(v) - HW) + 0.04;
  return min(max(e.x, e.y), 0.0) + length(max(e, 0.0)) - 0.04;
}
vec2 handNormal(vec2 p, vec2 d, float len) {
  float u = dot(p, d), v = d.x * p.y - d.y * p.x;
  if (u < 0.0) return p / max(length(p), 1e-4);
  return u - len > abs(v) - HW ? d : vec2(-d.y, d.x) * sign(v);
}
// how much of the light a hand takes from a point dz below it
float handShadow(vec2 p, vec2 d, float len, float dz, float px) {
  float k = dz * 0.22 + px;
  return 1.0 - smoothstep(-k, k, handSD(p + L.xy / L.z * dz, d, len));
}

// gaussian-blurred rectangle, for the shadow of the whole panel on the wall
float phi(float x) { return 0.5 + 0.5 * sign(x) * sqrt(1.0 - exp(-0.6366 * x * x)); }
float blurBox(vec2 p, vec2 half_, float s) {
  vec2 a = vec2(phi((p.x + half_.x) / s), phi((p.y + half_.y) / s));
  vec2 b = vec2(phi((p.x - half_.x) / s), phi((p.y - half_.y) / s));
  return (a.x - b.x) * (a.y - b.y);
}

vec3 wallColour(vec2 q) {
  vec2 w = q * (EYE + PD) / EYE;
  float light = 1.0 + 0.045 * clamp(dot(q, L.xy) / 60.0, -1.0, 1.0) - 0.05 * smoothstep(20.0, 130.0, length(q));
  float sh = 0.36 * blurBox(w + L.xy / L.z * (PD + 0.5), vec2(PW, PH), 1.15)
           + 0.19 * blurBox(w + vec2(0.8, -0.35), vec2(PW, PH), 2.2)
           + 0.22 * blurBox(w + vec2(0.1, 0.15), vec2(PW, PH), 0.35);
  float c = lin(uWall + 2.4 * grain(q, 0.22) + 1.6 * grain(q, 0.9)) * light * (1.0 - sh);
  return c * vec3(1.004, 1.0, 0.992);
}

float faceLevel(vec2 q) {
  float g = clamp(0.5 + q.x / 100.0 + q.y / 180.0, 0.0, 1.0);
  return mix(uFaceLo, uFaceHi, g * g * (1.4 - 0.4 * g));
}
// the panel's own material under the light: s is the sRGB level of the lit face there
float shade(float s, float diffuse, float ambient) {
  return lin(s) * (uAmbient * ambient + (1.0 - uAmbient) * diffuse);
}

// what is seen through the mouth of one recess
float recess(vec2 q, vec2 c, vec4 h, float level, float px) {
  // hands below the face project inwards from where their plane would put them
  vec2 pf = q * (EYE + DEPTH) / EYE - c;
  float tex = 1.0 + 0.035 * grain(q, 0.11);

  // floor
  float r = length(pf);
  vec2 toRim = pf + L.xy / L.z * DEPTH;
  float k = DEPTH / L.z * 0.24 + px;
  float lit = 1.0 - smoothstep(-k, k, length(toRim) - R);
  lit *= 1.0 - 0.7 * handShadow(pf, h.xy, LONG, ZL + DEPTH, px);
  lit *= 1.0 - 0.7 * handShadow(pf, h.zw, SHORT, ZS + DEPTH, px);
  float ao = 1.0 - 0.4 * exp(-max(R - r, 0.0) / 0.55);
  ao *= 1.0 - 0.22 * exp(-max(handSD(pf, h.zw, SHORT), 0.0) / 0.45);
  ao *= 1.0 - 0.14 * exp(-max(handSD(pf, h.xy, LONG), 0.0) / 0.55);
  float col = shade(level, lit, ao) * tex;

  // side wall, where the line of sight meets it before the floor
  float wallCover = 1.0 - cover(r - R, px);
  if (wallCover > 0.0) {
    vec2 radial = pf / max(r, 1e-4);
    float nl = max(dot(-radial, normalize(L.xy)), 0.0);
    float wallShade = shade(level, 0.9 * nl, 0.65) * tex;
    col = mix(col, wallShade, wallCover);
  }

  // hands, lower one first
  for (int n = 1; n >= 0; n--) {
    float z = n == 0 ? ZL : ZS, len = n == 0 ? LONG : SHORT;
    vec2 d = n == 0 ? h.xy : h.zw;
    vec2 p = q * (EYE - z) / EYE - c;
    float sd = handSD(p, d, len);
    float a = cover(sd, px);
    if (a <= 0.0) continue;
    float bevel = smoothstep(-0.11, 0.0, sd);
    float facing = dot(handNormal(p, d, len), normalize(L.xy));
    float light = 0.95 + 0.05 * clamp(dot(p, L.xy) / 4.0, -1.0, 1.0);
    light *= 1.0 + bevel * (facing > 0.0 ? 0.10 * facing : 0.34 * facing);
    if (n == 1) {                     // the long hand above shades this one
      light *= 1.0 - 0.45 * handShadow(p, h.xy, LONG, ZL - ZS, px);
      light *= 1.0 - 0.28 * exp(-max(handSD(p, h.xy, LONG), 0.0) / 0.13);
    }
    float hand = uHand > 128.0 ? lin(uHand) * light : lin(uHand) + 0.012 * max(facing, 0.0) * bevel;
    col = mix(col, hand * (1.0 + 0.02 * grain(q, 0.06)), a);
  }
  return col;
}

void main() {
  vec2 q = (gl_FragCoord.xy - 0.5 * uRes) / uScale;
  float px = 1.0 / uScale;
  float inPanel = cover(max(abs(q.x) - PW, abs(q.y) - PH), px);
  vec3 col = inPanel < 1.0 ? wallColour(q) : vec3(0.0);

  if (inPanel > 0.0) {
    float level = faceLevel(q) + (uHand > 128.0 ? 1.5 : 2.5) * grain(q, 0.14) + 1.2 * grain(q, 1.3);
    float face = lin(level);

    // arris of the slab: bright where it turns to the light
    vec2 e = vec2(PW, PH) - abs(q);
    float edge = min(e.x, e.y);
    if (edge < 0.16) {
      vec2 n = e.x < e.y ? vec2(sign(q.x), 0.0) : vec2(0.0, sign(q.y));
      float t = dot(n, normalize(L.xy));
      face = mix(lin(level + (t > 0.0 ? 34.0 : -6.0) * abs(t)), face, smoothstep(0.03, 0.16, edge));
    }

    vec2 cell = clamp(floor(vec2(q.x / PITCH + 4.0, 1.5 - q.y / PITCH)), vec2(0.0), vec2(${COLS - 1}.0, 2.0));
    vec2 c = vec2((cell.x - 3.5) * PITCH, (1.0 - cell.y) * PITCH);
    float r = length(q - c);
    if (r < R + CHAMFER + px) {
      // the eased lip of the recess
      vec2 radial = (q - c) / max(r, 1e-4);
      vec3 n = normalize(vec3(-radial * 0.85, 1.0));
      float spec = pow(max(dot(n, normalize(L + vec3(0.0, 0.0, 1.0))), 0.0), 14.0);
      float lip = lin(mix(level * 0.75, uRim, spec));
      float onLip = cover(r - R - CHAMFER, px);
      float roll = smoothstep(R, R + CHAMFER, r);
      face = mix(face, mix(lip, face, roll * roll), onLip);
      float hole = cover(r - R, px);
      if (hole > 0.0) face = mix(face, recess(q, c, uHands[int(cell.y) * ${COLS} + int(cell.x)], level, px), hole);
    }
    col = mix(col, vec3(face) * (uHand > 128.0 ? vec3(0.985, 1.005, 1.0) : vec3(1.0)), inPanel);
  }

  vec3 s = vec3(srgb(col.r), srgb(col.g), srgb(col.b));
  frag = vec4(s + (hash(gl_FragCoord.xy) - 0.5) / 255.0, 1.0);
}`;

export function createRenderer(canvas) {
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, powerPreference: 'low-power' });
  if (!gl) throw new Error('WebGL2 is not available');
  let prog, loc, cache;          // cache: the whole scene, kept so that a frame only redoes the 24 dials
  const build = () => {
    prog = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(prog, s);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    loc = Object.fromEntries(['uRes', 'uScale', 'uHands', 'uWall', 'uFaceLo', 'uFaceHi', 'uHand', 'uAmbient', 'uRim']
      .map(n => [n, gl.getUniformLocation(prog, n)]));
    cache = { fbo: gl.createFramebuffer(), buf: gl.createRenderbuffer(), key: '' };
  };
  build();
  canvas.addEventListener('webglcontextlost', e => e.preventDefault());
  const hands = new Float32Array(CLOCKS * 4);

  return {
    gl,
    rebuild: build,
    /** angles: 48 degrees (clockwise from 12), long and short hand alternating. */
    draw(angles, edition = 'black') {
      const W = canvas.width, H = canvas.height, e = EDITIONS[edition];
      for (let i = 0; i < CLOCKS * 2; i++) {
        const a = angles[i] * Math.PI / 180;
        hands[2 * i] = Math.sin(a); hands[2 * i + 1] = Math.cos(a);
      }
      gl.viewport(0, 0, W, H);
      gl.uniform2f(loc.uRes, W, H);
      gl.uniform1f(loc.uScale, scaleFor(W, H));
      gl.uniform4fv(loc.uHands, hands);
      gl.uniform1f(loc.uWall, e.wall); gl.uniform1f(loc.uFaceLo, e.faceLo); gl.uniform1f(loc.uFaceHi, e.faceHi);
      gl.uniform1f(loc.uHand, e.hand); gl.uniform1f(loc.uAmbient, e.ambient); gl.uniform1f(loc.uRim, e.rim);
      const scale = scaleFor(W, H), key = `${W}x${H}:${edition}`;
      if (cache.key !== key) {
        cache.key = key;
        gl.bindRenderbuffer(gl.RENDERBUFFER, cache.buf);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, W, H);
        gl.bindFramebuffer(gl.FRAMEBUFFER, cache.fbo);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, cache.buf);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      // Chrome clears a fresh canvas buffer at the first draw or clear, not at a blit: without this it would
      // wipe the copied scene when the dials are drawn.
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, cache.fbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.enable(gl.SCISSOR_TEST);
      const half = G.dialR * scale + 2;
      for (let c = 0; c < CLOCKS; c++) {
        const x = W / 2 + (c % COLS - 3.5) * G.pitch * scale, y = H / 2 + (1 - (c / COLS | 0)) * G.pitch * scale;
        gl.scissor(Math.floor(x - half), Math.floor(y - half), Math.ceil(2 * half) + 1, Math.ceil(2 * half) + 1);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      gl.disable(gl.SCISSOR_TEST);
    },
  };
}

/** Device pixels per centimetre: the panel takes most of the window, with wall around it. */
export const scaleFor = (W, H) => Math.min(W * (W < H ? 0.93 : 0.82) / G.panelW, H * 0.74 / G.panelH);
