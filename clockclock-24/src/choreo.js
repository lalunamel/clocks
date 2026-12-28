// Choreographies: from a resting pose to a time, as a list of parts for each of the 48 motors.
// A plan is built from stages; within a stage every motor gets a signed turn, a delay and a length.
import { COLS, CLOCKS } from './digits.js';
import { AMAX, minTime, moveParts, partsDuration, mod, turn } from './motion.js';

export const HANDS = CLOCKS * 2;   // motor i: clock i >> 1, hand i & 1 (0 long, 1 short)

const col = i => (i >> 1) % COLS, row = i => (i >> 1) / COLS | 0, hand = i => i & 1;
const px = i => col(i) - 3.5, py = i => row(i) - 1;   // grid units from the panel centre
const deg = 180 / Math.PI;
const radial = i => mod(Math.atan2(px(i), -py(i)) * deg);
const line = base => i => base(i) + 180 * hand(i);   // both hands opposite: one straight stroke

/** Length of a move of d degrees at a cruising speed. */
const timeAt = (d, speed) => Math.max(minTime(d), Math.abs(d) / speed + 1.5 * speed / AMAX);

class Builder {
  constructor(from) { this.pos = from.slice(); this.parts = from.map(() => []); this.t = 0; }
  /** fn(i, pos) -> { d, dur, delay }. The stage lasts until the slowest motor is done. */
  stage(fn) {
    const moves = this.pos.map((p, i) => fn(i, p));
    for (const m of moves) { m.delay ??= 0; m.dur = Math.max(m.dur ?? 0, minTime(m.d)); }
    const len = Math.max(...moves.map(m => m.delay + m.dur));
    if (len <= 1e-9) return;
    moves.forEach((m, i) => {
      const p = this.parts[i];
      if (m.delay > 0) p.push([m.delay, 0, 0]);
      if (m.dur > 0) p.push(...moveParts(m.d, m.dur));
      const rest = len - m.delay - m.dur;
      if (rest > 1e-9) p.push([rest, 0, 0]);
      this.pos[i] += m.d;
    });
    this.t += len;
  }
  /** Everyone turns to a pose, all starting and ending together. */
  to(pose, dir = 0, { speed = 40, turns = 0 } = {}) {
    const d = this.pos.map((p, i) => turn(p, pose(i), dirOf(dir, i)) + 360 * turns * (dirOf(dir, i) || 1));
    const dur = Math.max(...d.map(x => timeAt(x, speed)));
    this.stage(i => ({ d: d[i], dur: d[i] ? dur : 0 }));
  }
  /** Everyone turns by the same amount (sign per motor), each starting after its own delay. */
  spin(amount, { speed = 45, delay = () => 0 } = {}) {
    const dur = timeAt(typeof amount === 'function' ? Math.abs(amount(0)) : Math.abs(amount), speed);
    this.stage(i => ({ d: typeof amount === 'function' ? amount(i) : amount, dur, delay: delay(i) }));
  }
  pause(s) { if (s > 0) this.stage(() => ({ d: 0, dur: s })); }
  /** Last stage: resolve into the time. Each clock gives its two hands the two angles so as to turn least. */
  finish(pairs, dir = 0, { speed = 40, turns = 0 } = {}) {
    const goal = new Array(HANDS);
    for (let c = 0; c < CLOCKS; c++) {
      const [a, b] = pairs[c], i = 2 * c;
      const cost = (x, y) => Math.abs(turn(this.pos[i], x, dirOf(dir, i))) + Math.abs(turn(this.pos[i + 1], y, dirOf(dir, i + 1)));
      const swap = cost(b, a) < cost(a, b);
      goal[i] = swap ? b : a; goal[i + 1] = swap ? a : b;
    }
    this.to(i => goal[i], dir, { speed, turns });
  }
}

const dirOf = (dir, i) => typeof dir === 'function' ? dir(i) : dir;
const mirrored = i => col(i) < 4 ? 1 : -1;

// Each takes (builder, sign, calm) and leaves the builder somewhere to resolve from; returns [finishDir, finishOpts].
// sign flips the sense of rotation, so one figure comes in two hands.
export const CHOREOGRAPHIES = {
  // A full turn that runs across the columns.
  wave(b, s, calm) {
    b.to(line(() => 0), s, { speed: calm ? 34 : 45 });
    b.spin(s * 360, { speed: calm ? 40 : 55, delay: i => (s > 0 ? col(i) : 7 - col(i)) * 0.7 });
    return [s];
  },
  // Strokes fanned across the panel, turning together.
  fan(b, s, calm) {
    b.to(line(i => s * 22.5 * col(i)), 0, { speed: 36 });
    b.pause(0.6);
    b.spin(s * (calm ? 180 : 360), { speed: calm ? 30 : 45 });
    return [s];
  },
  // Left and right halves as mirror images.
  mirror(b, s, calm) {
    b.to(line(i => mirrored(i) * s * 45), i => mirrored(i) * s, { speed: 40 });
    b.spin(i => mirrored(i) * s * (calm ? 180 : 360), { speed: calm ? 32 : 48, delay: i => (3.5 - Math.abs(px(i))) * (calm ? 0.6 : 0.45) });
    return [i => mirrored(i) * s];
  },
  // Corner to corner.
  diagonal(b, s, calm) {
    const k = i => (s > 0 ? col(i) : 7 - col(i)) + row(i);
    b.to(line(() => 45 * s), s, { speed: 40 });
    b.spin(s * (calm ? 180 : 360), { speed: calm ? 36 : 52, delay: i => k(i) * 0.55 });
    return [s];
  },
  // Strokes point out from the centre, then the whole field turns over.
  radial(b, s, calm) {
    b.to(line(radial), 0, { speed: 36 });
    b.spin(s * (calm ? 180 : 360), { speed: calm ? 30 : 42, delay: i => Math.hypot(px(i), py(i) * 1.3) * 0.35 });
    return [s];
  },
  // The two hands of every clock open against each other and close again.
  scissors(b, s) {
    b.to(() => 180, 0, { speed: 40 });
    b.spin(i => (hand(i) ? -s : s) * 360, { speed: 55, delay: i => Math.abs(px(i)) * 0.45 });
    return [i => (hand(i) ? -s : s)];
  },
  // Tangents to circles round the centre.
  vortex(b, s) {
    b.to(line(i => radial(i) + 90), s, { speed: 40 });
    b.spin(s * 180, { speed: 30 });
    b.spin(s * 360, { speed: 55, delay: i => Math.abs(px(i)) * 0.3 });
    return [s];
  },
  // Right angles that close into diamonds over each 2 x 2 group, then turn against their neighbours.
  diamonds(b, s) {
    const corner = i => {
      const right = col(i) & 1, low = row(i) & 1;
      return mod((low ? (right ? 315 : 45) : (right ? 225 : 135)) + (hand(i) ? -45 : 45));
    };
    const alt = i => ((col(i) + row(i)) & 1 ? -s : s);
    b.to(corner, 0, { speed: 38 });
    b.pause(0.8);
    b.spin(i => alt(i) * 360, { speed: 45 });
    return [alt];
  },
  // Rows run against each other.
  rows(b, s) {
    const way = i => (row(i) & 1 ? -s : s);
    b.to(line(() => 90), 0, { speed: 40 });
    b.spin(i => way(i) * 360, { speed: 55, delay: i => (way(i) > 0 ? col(i) : 7 - col(i)) * 0.4 });
    return [way];
  },
  // Two turns with the short hand lagging, so strokes open into angles and close.
  unfold(b, s) {
    b.to(() => 225, s, { speed: 40 });
    b.spin(i => s * (hand(i) ? 360 : 540), { speed: 55, delay: i => (col(i) + (2 - row(i))) * 0.3 });
    return [s];
  },
};

export const ARRANGEMENTS = {
  elaborate: Object.keys(CHOREOGRAPHIES),
  medium: ['wave', 'fan', 'mirror', 'diagonal', 'radial'],
  minimal: ['direct'],
};

/**
 * Parts for all 48 motors from resting angles `from` to the 24 angle pairs `pairs`.
 * name 'direct' moves only what has to move, the shorter way.
 * Every motor's parts last `duration`.
 */
export function plan(from, pairs, name = 'direct', { sign = 1, calm = false } = {}) {
  const b = new Builder(from);
  if (name === 'direct') b.finish(pairs, 0, { speed: 45 });
  else {
    const [dir, opts] = CHOREOGRAPHIES[name](b, sign, calm);
    b.pause(0.3);
    b.finish(pairs, dir, { speed: calm ? 45 : 42, ...opts });
  }
  return { parts: b.parts, duration: b.t, end: b.pos };
}

export const duration = partsDuration;
