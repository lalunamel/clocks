// Decides when the motors move. No DOM, no clock of its own: every call is given the time in seconds.
import { timePose, CLOCKS, PARK } from './digits.js';
import { Track, stopParts, partsDuration, partDistance } from './motion.js';
import { plan, ARRANGEMENTS, HANDS } from './choreo.js';

export const localTime = t => { const d = new Date(t * 1000); return { h: d.getHours(), m: d.getMinutes() }; };

export class Clockwork {
  constructor(t, { format = 24, mode = 'medium', random = Math.random, clock = localTime, angles } = {}) {
    Object.assign(this, { format, mode, random, clock });
    angles ??= new Array(HANDS).fill(PARK);
    this.tracks = angles.map(a => new Track(t, a));
    this.bag = []; this.last = null; this.name = 'rest'; this.target = null;
    this.retarget(t);
  }

  pose(t) { const { h, m } = this.clock(t); return timePose(h, m, this.format); }
  state(t) { return this.tracks.map(k => k.at(t)); }
  get start() { return Math.min(...this.tracks.map(k => k.t0)); }
  get end() { return Math.max(...this.tracks.map(k => k.end)); }
  /** Is anything turning at time t (or about to within `lead` seconds)? */
  moving(t, lead = 0) { return t < this.end && t + lead > this.start; }

  pick() {
    const pool = ARRANGEMENTS[this.mode];
    if (pool.length === 1) return pool[0];
    this.bag = this.bag.filter(n => pool.includes(n));
    if (!this.bag.length) this.bag = pool.slice();
    let i = Math.floor(this.random() * this.bag.length);
    if (this.bag[i] === this.last) i = (i + 1) % this.bag.length;
    return this.last = this.bag.splice(i, 1)[0];
  }

  make(from, pairs, name) {
    return plan(from, pairs, name, { sign: this.random() < 0.5 ? -1 : 1, calm: this.mode === 'medium' });
  }

  /** Call often. Once the motors are at rest, lays down the move that ends on the next minute. */
  update(t) {
    if (t < this.end) return;
    const next = (Math.floor(Math.max(t, this.target ?? t) / 60) + 1) * 60;
    const from = this.tracks.map(k => k.a1), pairs = this.pose(next + 0.5);
    let name = this.pick(), p = this.make(from, pairs, name);
    if (next - p.duration < t) { name = 'direct'; p = this.make(from, pairs, name); }
    const t0 = Math.max(t, next - p.duration);
    this.tracks = from.map((a, i) => new Track(t0, a, p.parts[i]));
    this.name = name; this.target = next;
  }

  /**
   * Leave whatever is running and go to the time that will be current on arrival.
   * Motors keep their angle and speed: each brakes to rest first, then the new plan starts for all together.
   */
  retarget(t, name = 'direct') {
    const now = this.state(t);
    const stops = now.map(s => stopParts(s.v));
    const wait = Math.max(0, ...stops.map(partsDuration));
    const from = now.map((s, i) => stops[i].reduce((a, p) => a + partDistance(p), s.a));
    const sign = this.random() < 0.5 ? -1 : 1, calm = this.mode === 'medium';
    // How long the plan takes depends on the time it shows, and the other way round. `minute` only ever grows,
    // so this settles; a plan that would arrive before its minute has begun waits for it.
    let minute = Math.floor((t + wait) / 60), p, early;
    for (;;) {
      p = plan(from, this.pose(minute * 60 + 30), name, { sign, calm });
      const a = t + wait + p.duration, m = Math.floor(a / 60);
      early = Math.max(0, minute * 60 - a);
      if (m <= minute) break;
      minute = m;
    }
    const arrive = t + wait + early + p.duration;
    this.tracks = from.map((a, i) => {
      const rest = wait + early - partsDuration(stops[i]);
      const parts = [...stops[i], ...(rest > 1e-9 ? [[rest, 0, 0]] : []), ...p.parts[i]];
      return new Track(t, now[i].a, parts);
    });
    this.name = name; this.target = arrive;
  }

  danceNow(t) {
    const m = ARRANGEMENTS.medium;
    this.retarget(t, this.mode === 'minimal' ? m[Math.floor(this.random() * m.length)] : this.pick());
  }

  set(t, { format = this.format, mode = this.mode }) {
    if (format === this.format && mode === this.mode) return;
    this.format = format; this.mode = mode;
    this.retarget(t);
  }

  /** After a gap (tab hidden, machine asleep, clock changed): stand where `angles` says and go to the present time. */
  resume(t, angles) {
    this.tracks = angles.map(a => new Track(t, a));
    this.target = null;
    this.retarget(t);
  }
}

export { CLOCKS };
