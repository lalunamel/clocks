// A hand is a motor. Its path is a list of velocity ramps with a smoothstep shape, so angle and speed are
// continuous and acceleration is continuous and zero at every joint. Everything here is a pure function of time.
// Units: degrees, seconds.

// Measured on the maker's video: hands cruise at about 70 deg/s at most and take about a second to get there.
export const VMAX = 72;   // deg/s
export const AMAX = 90;   // deg/s^2

const PEAK = 1.5;         // peak of the smoothstep slope: a ramp of dv takes PEAK*|dv|/AMAX seconds

/** Shortest time for a rest-to-rest move of d degrees. */
export function minTime(d) {
  d = Math.abs(d);
  if (d >= PEAK * VMAX * VMAX / AMAX) return d / VMAX + PEAK * VMAX / AMAX;
  return 2 * Math.sqrt(PEAK * d / AMAX);
}

/** Rest-to-rest move of d degrees (signed) lasting T seconds, as parts [duration, v0, v1]. T is raised if too short. */
export function moveParts(d, T) {
  if (Math.abs(d) < 1e-9) return T > 0 ? [[T, 0, 0]] : [];
  const D = Math.abs(d), s = Math.sign(d);
  T = Math.max(T ?? 0, minTime(D));
  // D = v (T - ramp), ramp = PEAK v / AMAX
  const vp = (T - Math.sqrt(Math.max(0, T * T - 4 * PEAK * D / AMAX))) / (2 * PEAK / AMAX);
  const tr = PEAK * vp / AMAX, v = s * vp;
  return [[tr, 0, v], [Math.max(0, T - 2 * tr), v, v], [tr, v, 0]];
}

/** Brake from speed v to rest. */
export const stopParts = v => Math.abs(v) < 1e-9 ? [] : [[PEAK * Math.abs(v) / AMAX, v, 0]];

export const partDistance = p => p[0] * (p[1] + p[2]) / 2;
export const partsDuration = parts => parts.reduce((s, p) => s + p[0], 0);
export const partsDistance = parts => parts.reduce((s, p) => s + partDistance(p), 0);

export class Track {
  /** Starts at angle a0 (unwrapped degrees) at time t0; holds still after the last part. */
  constructor(t0, a0, parts = []) {
    this.t0 = t0; this.a0 = a0; this.parts = parts;
    this.end = t0 + partsDuration(parts);
    this.a1 = a0 + partsDistance(parts);
  }
  /** Angle, speed and acceleration at time t. */
  at(t) {
    if (t >= this.end) return { a: this.a1, v: 0, acc: 0 };
    let s = t - this.t0, a = this.a0;
    if (s <= 0) return { a, v: this.parts[0]?.[1] ?? 0, acc: 0 };
    for (const p of this.parts) {
      const [d, v0, v1] = p;
      if (s < d) {
        const u = s / d, dv = v1 - v0;
        return {
          a: a + d * (v0 * u + dv * (u * u * u - u * u * u * u / 2)),
          v: v0 + dv * u * u * (3 - 2 * u),
          acc: dv / d * 6 * u * (1 - u),
        };
      }
      s -= d; a += partDistance(p);
    }
    return { a: this.a1, v: 0, acc: 0 };
  }
}

export const mod = a => ((a % 360) + 360) % 360;

/** Signed turn from angle a to angle b: dir 1 clockwise, -1 anticlockwise, 0 whichever is shorter. */
export function turn(a, b, dir = 0) {
  const cw = mod(b - a);
  const c = cw < 1e-6 || cw > 360 - 1e-6 ? 0 : cw;
  if (dir > 0) return c;
  if (dir < 0) return c ? c - 360 : 0;
  return c > 180 ? c - 360 : c;
}
