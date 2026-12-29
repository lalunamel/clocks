// What is seen through the glass: a street at dusk in the rain, out of focus. The still part is painted once
// (BACK); the falling drops, the splashes on the road and the shimmer of its reflections are laid over it each frame
// (LIVE). Positions here are in world units with y down, like the sim.
const COMMON = `
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y); }
const float HORIZON = 700.0;
// lamps: x as a share of the width, height of the head, size
const vec3 LAMP[4] = vec3[](vec3(0.075, 250.0, 1.0), vec3(0.245, 515.0, 0.5), vec3(0.775, 535.0, 0.45), vec3(0.935, 330.0, 0.85));
const vec3 WARM = vec3(1.0, 0.68, 0.34);
// how strongly the lamps light the air at p
float lit(vec2 p, float W) {
  float s = 0.0;
  for (int i = 0; i < 4; i++) { vec2 d = p - vec2(LAMP[i].x * W, LAMP[i].y + 50.0); s += LAMP[i].z * exp(-dot(d, d * vec2(1.0, 0.55)) / (170.0 * 170.0 * LAMP[i].z)); }
  return s;
}`;

export const BACK_FS = `${COMMON}
in vec2 uv; out vec4 o; uniform vec2 world;

// a row of houses: soft dark blocks with a few lit windows
vec3 houses(vec3 c, vec2 p, float wide, float base, float rise, vec3 tone, float soft, float seed) {
  float i = floor(p.x / wide + seed), top = base - rise * (0.35 + 0.65 * hash(vec2(i, seed)));
  float a = smoothstep(top - soft, top + soft, p.y);
  c = mix(c, tone, a);
  vec2 cell = vec2(34.0, 42.0), k = floor(p / cell), m = (k + 0.3 + 0.4 * vec2(hash(k), hash(k + 5.0))) * cell;
  if (hash(k + seed) > 0.9 && m.y > top + 24.0 && m.y < HORIZON - 16.0)
    c += WARM * (0.16 + 0.3 * hash(k + 2.0)) * smoothstep(soft + 8.0, 3.0, length((p - m) * vec2(1.0, 0.8))) * a;
  return c;
}

void main() {
  float W = world.x;
  vec2 p = vec2(uv.x, 1.0 - uv.y) * world;
  vec3 c = mix(vec3(0.075, 0.11, 0.17), vec3(0.33, 0.38, 0.44), pow(clamp(p.y / HORIZON, 0.0, 1.0), 1.6));
  c += (noise(p / vec2(420.0, 150.0)) + 0.5 * noise(p / vec2(160.0, 70.0)) - 0.75) * 0.085;           // low cloud
  c = houses(c, p, 150.0, HORIZON, 250.0, vec3(0.175, 0.215, 0.27), 16.0, 3.0);
  c = houses(c, p, 110.0, HORIZON + 6.0, 150.0, vec3(0.085, 0.11, 0.145), 9.0, 11.0);
  // trees at the sides
  for (int i = 0; i < 14; i++) {
    float f = float(i), side = i < 7 ? 0.0 : 1.0;
    vec2 m = vec2(mix(0.0, W, side) + (side == 0.0 ? 1.0 : -1.0) * (hash(vec2(f, 1.0)) * 270.0 - 20.0), 450.0 + hash(vec2(f, 2.0)) * 200.0);
    float r = 55.0 + 65.0 * hash(vec2(f, 3.0)), d = length(p - m) + (noise(p / 22.0) - 0.5) * 40.0;
    c = mix(c, vec3(0.045, 0.07, 0.085), 0.9 * smoothstep(r + 18.0, r - 18.0, d));
  }
  // the road, wet: dim, with the sky and the lamps lying in it
  if (p.y > HORIZON) {
    float t = (p.y - HORIZON) / (1000.0 - HORIZON);
    vec3 road = mix(vec3(0.20, 0.24, 0.29), vec3(0.045, 0.06, 0.085), pow(t, 0.55));
    road += (noise(p / vec2(260.0, 26.0)) - 0.5) * 0.06;
    c = mix(c, road, smoothstep(HORIZON - 4.0, HORIZON + 10.0, p.y));
  }
  for (int i = 0; i < 4; i++) {
    float x = LAMP[i].x * W, y = LAMP[i].y, s = LAMP[i].z;
    vec2 d = p - vec2(x, y);
    float post = smoothstep(9.0 * s + 3.0, 2.0 * s, abs(d.x)) * step(y, p.y) * step(p.y, HORIZON + 90.0 * s);
    c = mix(c, vec3(0.03, 0.04, 0.055), post * 0.85);
    float r = length(d);
    c += WARM * s * (0.55 * exp(-r / (30.0 * s)) + 0.13 * exp(-r / (130.0 * s)));
    c = mix(c, vec3(1.0, 0.87, 0.62), smoothstep(30.0 * s + 5.0, 16.0 * s, r) * 0.95);
  }
  o = vec4(c, 1);
}`;

export const LIVE_FS = `${COMMON}
in vec2 uv; out vec4 o; uniform vec2 world; uniform sampler2D back; uniform float time;

// one depth of falling drops: a short bright streak with a rounder head, one here and there in slanting columns
float fall(vec2 p, float col, float gap, float speed, float len, float r, float seed) {
  p.x += p.y * 0.07;
  float i = floor(p.x / col);
  float y = p.y - time * speed * (0.9 + 0.2 * hash(vec2(i, seed))) + hash(vec2(i, seed + 1.0)) * gap;
  float j = floor(y / gap);
  vec2 h = vec2(hash(vec2(i, j) + seed), hash(vec2(j, i) + seed + 3.0));
  if (h.x > 0.78) return 0.0;
  float x = p.x - (i + 0.25 + 0.5 * h.y) * col;
  float t = y - j * gap - (gap - len - 2.0 * r) * h.y - r;            // 0 at the tail, len at the head
  float k = clamp(t / len, 0.0, 1.0);
  float d = length(vec2(x, t - k * len)) / (r * (0.35 + 0.65 * k));
  return smoothstep(1.0, 0.1, d) * (0.15 + 0.85 * k * k);
}

// rings where drops strike the road, drawn on the ground plane so they lie flat
float rings(vec2 p) {
  if (p.y < HORIZON) return 0.0;
  float z = 300.0 / max(p.y - HORIZON + 14.0, 1.0);
  vec2 g = vec2((p.x - world.x * 0.5) * z / 55.0, z * 3.2), id = floor(g);
  float s = 0.0;
  for (int a = -1; a <= 1; a++) for (int b = -1; b <= 1; b++) {
    vec2 k = id + vec2(a, b);
    if (hash(k + 4.0) > 0.55) continue;
    float t = time * (0.9 + 0.5 * hash(k + 9.0)) + hash(k), n = floor(t); t -= n;
    vec2 m = k + 0.15 + 0.7 * vec2(hash(k + n * 0.37), hash(k.yx + n * 0.71));
    float d = length(g - m) - t * 0.95;
    s += exp(-d * d * 140.0) * (1.0 - t) * (1.0 - t);
  }
  return s * smoothstep(HORIZON + 6.0, HORIZON + 40.0, p.y);
}

void main() {
  float W = world.x;
  vec2 p = vec2(uv.x, 1.0 - uv.y) * world;
  float road = smoothstep(HORIZON - 2.0, HORIZON + 12.0, p.y);
  float shake = (noise(vec2(p.x / 40.0, p.y / 7.0 - time * 3.0)) - 0.5) * road;
  vec3 c = texture(back, uv + vec2(shake * 7.0 / W, 0)).rgb;
  // reflections: long broken columns of light under each lamp and under the sky
  float broken = 0.45 + 1.1 * noise(vec2(p.x / 55.0, p.y / 9.0 - time * 2.2));
  for (int i = 0; i < 4; i++) {
    float x = p.x - LAMP[i].x * W + shake * 30.0, y = p.y - HORIZON;
    float s = LAMP[i].z, w = 12.0 * s + 8.0 + y * 0.07;
    c += road * WARM * s * 0.62 * exp(-x * x / (w * w)) * exp(-y / 210.0) * broken;
  }
  float glow = lit(p, W);
  c += road * rings(p) * 0.85 * (vec3(0.14, 0.17, 0.21) + WARM * glow * 0.6);
  // the rain: far and fine, then nearer, larger and softer; it shows most against the lamps
  vec3 rain = mix(vec3(0.62, 0.72, 0.84), vec3(1.0, 0.82, 0.55), clamp(glow * 1.2, 0.0, 1.0));
  float far = fall(p, 17.0, 150.0, 620.0, 30.0, 2.0, 1.0) + fall(p + 7.0, 23.0, 190.0, 700.0, 36.0, 2.2, 5.0);
  float mid = fall(p, 46.0, 330.0, 1000.0, 58.0, 3.6, 9.0);
  float near = fall(p, 150.0, 760.0, 1500.0, 105.0, 8.0, 13.0);
  c += rain * (far * (0.19 + 0.35 * glow) + mid * (0.36 + 0.5 * glow) + near * (0.42 + 0.45 * glow));
  o = vec4(c + (hash(p + fract(time)) - 0.5) / 255.0, 1);
}`;
