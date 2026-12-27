// Clock controller: drives coil currents only. The fluid does whatever physics makes it do.
// Pure JS (no DOM, no GPU) so it can be unit tested in node.
import { COLS, ROWS, NMAG, W, PITCH, SCALE, BLOB_SCALE, POOL_FILL, PARAMS } from './config.js';
import { FONT, FONT_W, DIGIT_TOP, DIGIT_COL, COLON, POOLSIDE, CLOCKABLE, cells as span } from './layout.js';
import { createSlugClock } from './slug.js';

const BOTTOM = ROWS - 1;                   // row just above the pool
const LOW = POOLSIDE;
const HORIZON = 160;                       // planning horizon, in hops
const SLACK = 12;                          // extra hops a route may spend waiting or detouring
// search scratch, reused between calls
const closed = new Uint32Array(HORIZON * NMAG), gCost = new Float64Array(HORIZON * NMAG), parent = new Int32Array(HORIZON * NMAG), stamp = new Uint32Array(HORIZON * NMAG);
let epoch = 0;
const rowOf = i => (i / COLS) | 0, colOf = i => i % COLS;

const NB4 = [], NB8 = [];
for (let i = 0; i < NMAG; i++) {
  const r = rowOf(i), c = colOf(i), a = [], b = [];
  for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
    const y = r + dr, x = c + dc;
    if ((!dr && !dc) || y < 0 || y >= ROWS || x < 0 || x >= COLS) continue;
    b.push(y * COLS + x);
    if (!dr || !dc) a.push(y * COLS + x);
  }
  NB4.push(a); NB8.push(b);
}

// Pool draw. The fluid a row-8 coil gathers and can carry off is set by its current and by how far the pool surface has
// dropped: [level mm, current that brings up one blob], measured in the solver (dev/bench.html?t=draw).
const DRAW = [[3.5, 0.29], [5, 0.212], [6.5, 0.2], [8, 0.19], [9.5, 0.182]];
export function drawCurrent(level) {
  let i = 1;
  while (i < DRAW.length - 1 && level > DRAW[i][0]) i++;
  const [a, b] = [DRAW[i - 1], DRAW[i]];
  return a[1] + (b[1] - a[1]) * Math.max(0, Math.min(1, (level - a[0]) / (b[0] - a[0])));
}

/** '12:34', ' 9:05' or '9:05' (blank leading digit) -> Set of magnet indices. */
export function timeCells(str) {
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(str);
  if (!m) throw new Error(`bad time "${str}"`);
  // (the one-digit tank has one place for a digit: it shows the last of the four, the minutes' units)
  const digits = (m[1].padStart(2, ' ') + m[2]).slice(4 - DIGIT_COL.length);
  if (!CLOCKABLE) throw new Error('this magnet grid is too narrow for digits');
  const out = new Set(COLON);
  for (let d = 0; d < DIGIT_COL.length; d++) {
    if (digits[d] === ' ') continue;
    const g = FONT[+digits[d]];
    for (let k = 0; k < g.length; k++) if (g[k] === '1') out.add((DIGIT_TOP + ((k / FONT_W) | 0)) * COLS + DIGIT_COL[d] + (k % FONT_W));
  }
  return out;
}

// Minimum-cost assignment (Hungarian, O(n^3)), square matrix. Returns column of each row.
function hungarian(cost) {
  const n = cost.length, u = new Float64Array(n + 1), v = new Float64Array(n + 1);
  const p = new Int32Array(n + 1), way = new Int32Array(n + 1);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Float64Array(n + 1).fill(Infinity), used = new Uint8Array(n + 1);
    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta = Infinity, j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const res = new Array(n);
  for (let j = 1; j <= n; j++) res[p[j] - 1] = j - 1;
  return res;
}

// 4-connected hop distances from `start`, not passing through `blocked`.
function bfs(start, blocked) {
  const d = new Int32Array(NMAG).fill(1000);
  d[start] = 0;
  const q = [start];
  for (let h = 0; h < q.length; h++) for (const n of NB4[q[h]]) {
    if (d[n] < 1000) continue;
    d[n] = d[q[h]] + 1;
    if (!blocked.has(n)) q.push(n);
  }
  return d;
}

// Cheapest 4-connected route to `to` from `from` (-1: from anywhere on the bottom row), strongly
// avoiding `walls`. Returns the cells, source first, and its cost.
function route(from, to, walls) {
  const d = new Float64Array(NMAG).fill(Infinity), prev = new Int32Array(NMAG).fill(-1);
  const open = new Heap();
  d[to] = 0;
  open.push(0, to);
  while (open.size) {
    const c = open.pop();
    if (from < 0 ? rowOf(c) === BOTTOM && c !== to : c === from) {
      const cells = [c];
      for (let x = c; x !== to;) cells.push(x = prev[x]);
      return { cells, cost: d[c] };
    }
    for (const n of NB4[c]) {
      const nd = d[c] + 1 + (n !== from && walls.has(n) ? 100 : 0);
      if (nd < d[n]) { d[n] = nd; prev[n] = c; open.push(nd, n); }
    }
  }
  return { cells: [from < 0 ? to : from], cost: 1e4 };
}

/**
 * A cell walled in by held blobs (the middle bar of an 8) cannot be reached without ploughing
 * through one. So relay instead: the held neighbour moves in, and the newcomer takes its place.
 */
function relay(jobs, kept) {
  const out = [];
  for (const job of jobs) {
    if (job.kind === 'drop') { out.push(job); continue; }
    const walls = route(job.from, job.to, kept).cells.slice(1, -1).filter(c => kept.has(c));
    let to = job.to;
    for (let i = walls.length - 1; i >= 0; i--) {
      out.push({ kind: 'move', from: walls[i], to });
      kept.delete(walls[i]);
      to = walls[i];
    }
    out.push({ ...job, to });
  }
  return out;
}

class Heap {
  k = []; v = [];
  push(key, val) {
    const { k, v } = this;
    let i = k.length;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p]; i = p;
    }
    k[i] = key; v[i] = val;
  }
  pop() {
    const { k, v } = this, top = v[0], key = k.pop(), val = v.pop();
    if (k.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= k.length) break;
        if (c + 1 < k.length && k[c + 1] < k[c]) c++;
        if (k[c] >= key) break;
        k[i] = k[c]; v[i] = v[c]; i = c;
      }
      k[i] = key; v[i] = val;
    }
    return top;
  }
  get size() { return this.k.length; }
}

/**
 * Prioritised time-expanded A*. `kept` cells stay lit throughout. jobs: {kind:'move'|'drop'|'lift', from, to}.
 * Fills job.s0 (departure step), job.path (cell per step) and job.tier (0 = full clearance).
 */
function plan(jobs, kept, liftSteps, stagger, scarce) {
  const occ = new Uint8Array(HORIZON * NMAG);      // moving carriers
  const lastUse = new Int32Array(NMAG).fill(-10);
  const parkedFrom = new Int32Array(NMAG).fill(HORIZON);
  const waiting = new Set(jobs.filter(j => j.kind !== 'lift').map(j => j.from)); // unplanned sources
  for (const c of kept) parkedFrom[c] = 0;
  const lit = (c, k) => k >= parkedFrom[c] || waiting.has(c);
  // a draw leaves a dip in the pool that fills only slowly: spread the draws over the columns
  const drawn = Float64Array.from(scarce ?? new Float64Array(COLS));
  const used = (c, k) => k >= 0 && k < HORIZON && occ[k * NMAG + c] > 0;

  const free = (c, k, tier) => {
    if (used(c, k - 1) || used(c, k) || used(c, k + 1)) return false;
    if (tier === 0) for (const n of NB8[c]) if (used(n, k - 1) || used(n, k) || used(n, k + 1)) return false;
    if (tier === 1) for (const n of NB4[c]) if (used(n, k)) return false;
    return true;
  };

  function search(job, minStart, tier) {
    const open = new Heap();
    epoch++;
    const L = job.kind === 'lift' ? liftSteps : 0, near = job.topUp ? 4 : 1;
    const h = c => job.kind === 'drop' ? BOTTOM - rowOf(c)
      : Math.abs(rowOf(c) - rowOf(job.to)) + Math.abs(colOf(c) - colOf(job.to));
    const sources = job.kind === 'lift'
      ? Array.from({ length: COLS }, (_, c) => BOTTOM * COLS + c).filter(c => c !== job.to)
      : [job.from];
    // bounded search, so a hopeless tier fails fast and clearance is relaxed instead of queueing for ages
    const direct = job.kind === 'move' ? h(job.from) : job.kind === 'drop' ? h(job.from) : BOTTOM - rowOf(job.to);
    const slack = tier === 0 ? SLACK : 5 * SLACK;
    const last = tier === 3 ? HORIZON - 2 : Math.min(HORIZON - 2, minStart + L + direct + slack);
    for (const c of sources) {
      for (let s = minStart + L; s <= Math.min(last, minStart + L + slack); s++) {
        if (job.kind === 'lift') {
          let ok = tier === 3 || !lit(c, s);
          // a pool draw is strong: whatever the tier, nothing else may be working right next to it
          for (let k = s - L; ok && k <= s; k++) ok = free(c, k, tier) && (tier === 3 || !NB4[c].some(n => used(n, k)));
          if (!ok) continue;
        }
        const id = s * NMAG + c, cost = (s - minStart - L) * 0.9 + (job.kind === 'lift' ? drawn[colOf(c)] : 0);
        stamp[id] = epoch;
        gCost[id] = cost;
        parent[id] = -1;
        open.push(cost + h(c), id);
      }
    }
    while (open.size) {
      const id = open.pop(), c = id % NMAG, k = (id / NMAG) | 0;
      if (closed[id] === epoch) continue;
      closed[id] = epoch;
      const done = job.kind === 'drop' ? rowOf(c) >= BOTTOM - (job.sweep ? 1 : 0) : c === job.to && k > lastUse[c] + 1;
      if (done) {
        const path = [c];
        let cur = id;
        while (parent[cur] >= 0) { cur = parent[cur]; path.push(cur % NMAG); }
        path.reverse();
        return { s0: (cur / NMAG) | 0, path };
      }
      if (k >= last) continue;
      for (const n of [c, ...NB4[c]]) {
        // row 8 sits in the pool: a carrier there at full current scoops litres, so a lift only ever goes straight up out of it
        if (job.kind === 'lift' && rowOf(n) === BOTTOM) continue;
        // and it neither lingers nor steps sideways near the pool, where it is still joined to it
        if (job.kind === 'lift' && rowOf(c) >= LOW && n !== c - COLS && n !== job.to) continue;
        const isLit = n !== job.to && n !== job.from && lit(n, k + 1);
        if (isLit && tier < 3) continue;
        if (!free(n, k + 1, tier)) continue;
        let step = n === c ? 0.9 : 1;
        if (isLit) step += 50;
        for (const m of NB8[n]) {
          // (a newcomer should reach its place from the most open side)
          if (m !== job.to && m !== job.from && lit(m, k + 1)) step += (rowOf(m) === rowOf(n) || colOf(m) === colOf(n)) ? 0.35 * near : 0.12 * near;
        }
        const nid = id - c + n + NMAG, ng = gCost[id] + step;
        if (stamp[nid] !== epoch || ng < gCost[nid]) {
          stamp[nid] = epoch;
          gCost[nid] = ng;
          parent[nid] = id;
          open.push(ng + h(n), nid);
        }
      }
    }
    return null;
  }

  function commit(job, order, res, tier) {
    job.s0 = res.s0; job.path = res.path; job.tier = tier; job.order = order;
    waiting.delete(job.from);
    if (job.kind === 'lift') for (let d = -2; d <= 2; d++) {
      const x = colOf(res.path[0]) + d;
      if (x >= 0 && x < COLS) drawn[x] += [0.5, 1.5, 3][2 - Math.abs(d)];
    }
    const n = res.path.length - 1;
    const mark = (c, k) => {
      if (k < 0 || k >= HORIZON) return;
      occ[k * NMAG + c]++;
      lastUse[c] = Math.max(lastUse[c], k);
    };
    if (job.kind === 'lift') for (let k = res.s0 - liftSteps; k < res.s0; k++) mark(res.path[0], k);
    res.path.forEach((c, i) => mark(c, res.s0 + i));
    if (job.kind === 'drop') for (let k = 1; k <= 2; k++) mark(res.path[n], res.s0 + n + k);
    else parkedFrom[job.to] = Math.min(parkedFrom[job.to], res.s0 + n);
  }

  let pending = jobs.map((job, i) => ({ job, order: i }));
  for (let last = 2; pending.length;) {
    const rest = [];
    for (const p of pending) {
      const minStart = Math.round(p.order * stagger) + (p.job.wait || 0);
      let res = null, tier = 0;
      for (; tier <= last; tier++) if ((res = search(p.job, minStart, tier))) break;
      if (res) commit(p.job, p.order, res, tier); else rest.push(p);
    }
    const progressed = rest.length < pending.length;
    pending = rest;
    if (!progressed) { if (last === 3) break; last = 3; } else last = 2;
  }
  // Unplannable (should not happen): give up on the route; the closed loop repairs the result.
  for (const p of pending) Object.assign(p.job, { s0: 0, path: [p.job.kind === 'drop' ? p.job.from : p.job.to], tier: 4 });
}

export function createClock(opts = {}) {
  if (opts.mode === 'slug') return createSlugClock(opts);
  const o = {
    volumePerBlob: 180 * BLOB_SCALE, drawGain: 0.9, dipGain: 0.5, stagger: 0.35, repairStagger: 0.25, hopTime: 0.5 * SCALE, holdCurrent: 0.95, carryCurrent: 1.3,
    liftTime: 1.0, slew: 80,
    // crossfade shape, as fractions of a hop: next coil is up at riseBy; the last one fades over fallFrom..1
    riseBy: 0.01, fallFrom: 0.04, fallBy: 0.07,
    farPenalty: 3,
    // closed loop (volumes as fractions of volumePerBlob). Dead band: nothing is done between low and high.
    lowFraction: 0.63, highFraction: 1.48, settleTime: 0.35, maxTries: 5, backoff: 30, budget: 80, refill: 0.3,
    strayVolume: 1.5 * SCALE * SCALE, // mm^3 in an unlit cell above the pool that is worth sweeping up
    // split / balance: the rich coil is nearly let go while its neighbour pulls, so the blob divides
    sinkCurrent: 0.3, shareCurrent: 0.25, shareTime: 0.35, dimCurrent: 0.8,
    ...opts,
  };
  const currents = new Float32Array(NMAG), want = new Float32Array(NMAG);
  let held = new Set();              // cells holding a blob that is not currently travelling
  let target = new Set();
  let jobs = [], T = 0, hop = o.hopTime, now = 0;
  let ops = [];                      // timed local current patterns: splits and balances
  const parked = new Map();          // unlit cells holding a split-off blob until it is carried away
  let quietSince = 0, seen = null, budget = o.budget;
  const lastSpent = new Float64Array(NMAG), pairs = new Map();   // end of the last activity; latest volume reading
  const heldSince = new Float64Array(NMAG);
  const tries = new Int32Array(NMAG), blockedUntil = new Float64Array(NMAG);
  const state = { time: null, moving: false, repairing: false, carriers: [] };
  const stats = { transitions: 0, topUps: 0, maxDuration: 0, duration: 0, tiers: [0, 0, 0, 0, 0], repairs: { total: 0, sweep: 0, split: 0, balance: 0, lift: 0 }, events: [] };

  const hold = c => { if (c >= 0 && !held.has(c)) { held.add(c); heldSince[c] = now; } };

  function start(list, kept) {
    hop = o.hopTime;
    // the few jobs of a repair need no spacing out beyond what the planner gives them
    const stagger = state.repairing ? o.repairStagger : list.length > 1 ? Math.min(1, Math.max(8, list.length * o.stagger) / (list.length - 1)) : 0;
    let scarce;
    if (seen) {
      // columns where the pool is low are poor places to draw from
      let all = 0;
      for (let c = 0; c < COLS; c++) all += seen[BOTTOM * COLS + c] / COLS;
      scarce = Float64Array.from({ length: COLS }, (_, c) => Math.max(0, all - seen[BOTTOM * COLS + c]) / 40);
    }
    plan(list, kept, Math.ceil(o.liftTime / hop - 1e-6), stagger, scarce);
    jobs = list;
    T = 0;
    let end = 0;
    for (const j of list) {
      stats.tiers[j.tier]++;
      end = Math.max(end, (j.s0 + j.path.length - 1) * hop);
    }
    stats.duration = end;
    stats.maxDuration = Math.max(stats.maxDuration, end);
    state.moving = list.length > 0;
  }

  const phase = j => (T - j.s0 * hop) / hop;        // in hops since departure

  // Freeze every travelling blob where it is, so a new plan can start from there.
  function abort() {
    for (const j of jobs) {
      const p = phase(j), n = j.path.length - 1;
      // a swept droplet is not a blob: forget it, it will be swept again if it is still there
      if (j.small) { if (p >= n && j.kind !== 'drop') hold(j.to); continue; }
      if (p < 0) { if (j.kind !== 'lift') hold(j.from); } else if (p >= n) { if (j.kind !== 'drop') hold(j.to); } else hold(j.path[Math.round(p)]);
    }
    jobs = []; ops = []; parked.clear();
    state.carriers.length = 0;
  }

  function retarget(next, instant) {
    target = next;
    tries.fill(0); blockedUntil.fill(0);
    state.repairing = false;
    budget = o.budget;
    pairs.clear();
    if (instant) {
      jobs = []; ops = []; parked.clear(); held = new Set(); state.carriers.length = 0; state.moving = false;
      quietSince = now; seen = null;
      for (const c of next) hold(c);
      currents.fill(0);
      for (const c of next) currents[c] = o.holdCurrent;
      return;
    }
    // go by what is really there: a held cell that is all but empty is not a blob to carry off (the sweep gets
    // the remains), and a good half-blob lying in an unlit cell is one
    if (seen) for (let i = 0; i < BOTTOM * COLS; i++) {
      if (held.has(i)) { if (!next.has(i) && seen[i] < 0.35 * o.volumePerBlob) held.delete(i); }
      else if (!jobs.length && seen[i] > 0.6 * o.volumePerBlob) held.add(i);
    }
    abort();
    quietSince = now;
    // a blob grown far too big is not worth keeping where it is: drain it and fetch a fresh one
    const bloated = c => seen !== null && seen[c] > 2.2 * o.volumePerBlob;
    const kept = new Set([...held].filter(c => next.has(c) && !bloated(c)));
    const surplus = [...held].filter(c => !next.has(c) || bloated(c));
    const needed = [...next].filter(c => !kept.has(c));
    held = new Set(kept);
    const S = surplus.length, N = needed.length;
    if (!S && !N) { state.moving = false; return; }
    stats.transitions++;
    // rows: surplus blobs, then pool sources; cols: needed cells, then drains
    const dist = surplus.map(s => bfs(s, kept));
    const cost = [];
    for (let i = 0; i < S + N; i++) {
      const row = new Array(S + N);
      for (let j = 0; j < S + N; j++) {
        if (i < S) // a long carry past lit neighbours sheds fluid: beyond a few hops, draining and drawing afresh is better
        row[j] = j < N && needed[j] === surplus[i] ? 1e4 : j < N ? dist[i][needed[j]] + o.farPenalty * Math.max(0, dist[i][needed[j]] - span(4)) : BOTTOM - rowOf(surplus[i]) + 4;
        else row[j] = j < N ? BOTTOM - rowOf(needed[j]) + 6 : 0;
      }
      cost.push(row);
    }
    const match = hungarian(cost);
    const moves = [], drops = [], lifts = [];
    for (let i = 0; i < S + N; i++) {
      const j = match[i];
      if (i < S) {
        if (j < N) moves.push({ kind: 'move', from: surplus[i], to: needed[j] });
        else drops.push({ kind: 'drop', from: surplus[i], to: -1 });
      } else if (j < N) lifts.push({ kind: 'lift', from: -1, to: needed[j] });
    }
    // drops clear the way; lifts fill from the top so later ones are not walled in
    drops.sort((a, b) => rowOf(b.from) - rowOf(a.from) || a.from - b.from);
    const depth = new Map(lifts.map(j => [j.to, route(-1, j.to, next).cost]));
    lifts.sort((a, b) => depth.get(b.to) - depth.get(a.to) || rowOf(a.to) - rowOf(b.to) || a.to - b.to);
    moves.sort((a, b) => colOf(a.to) - colOf(b.to));
    const list = relay([...moves, ...drops, ...lifts], kept);
    held = new Set(kept);
    start(list, kept);
  }

  // ---------------- closed loop: coil currents decided from the per-cell volumes alone
  // there is also a budget for each new picture, slowly refilled, so that the display always comes to rest
  const ready = c => now >= blockedUntil[c] && budget >= 1;
  // bounded retries, then an exponentially growing pause: never a livelock
  function spend(c, kind) {
    budget--;
    lastSpent[c] = now;
    if (++tries[c] >= o.maxTries) blockedUntil[c] = now + o.backoff * 2 ** Math.min(tries[c] - o.maxTries, 5);
    stats.repairs.total++;
    stats.repairs[kind]++;
    state.repairing = true;
  }

  const note = (kind, a, b) => {
    const at = c => c < 0 ? 'pool' : `${rowOf(c)}.${colOf(c)}`;
    stats.events.push(`${now.toFixed(1)} ${kind} ${at(a)}=${Math.round(seen[a])} ${at(b)}${b >= 0 ? '=' + Math.round(seen[b]) : ''}`);
    if (stats.events.length > 200) stats.events.shift();
  };

  // Local moves, as timed current patterns: phases [seconds, [[cell, current], ...]].
  function operate(cells, phases, park, taken) {
    for (const c of cells) { taken.add(c); for (const n of NB4[c]) taken.add(n); }
    // the neighbours of the blob being let go are turned down a little, so that it divides where it is meant to
    const dim = NB4[cells[0]].filter(n => !cells.includes(n) && held.has(n));
    ops.push({ cells, phases, dim, park, t: 0 });
  }

  // Divide fluid between a rich cell and a poor or free neighbour.
  // Pushed harder only when the same pair did not budge before: overdoing it just swaps which one is too full.
  function share(rich, poor, taken, k = 0) {
    operate([rich, poor], [[o.shareTime * (1 + 0.3 * k), [[rich, o.shareCurrent - 0.06 * k], [poor, o.carryCurrent]]]],
      held.has(poor) ? null : [poor, rich], taken);
  }

  // Overfull cell on the lowest row of a digit: pull some of it down the two coils below and let it fall to the pool.
  function bleed(r, taken) {
    const a = r + COLS, b = a + COLS;
    operate([r, a, b], [[0.4, [[r, 0.12], [a, o.carryCurrent]]], [0.4, [[r, o.holdCurrent], [b, 1]]]], null, taken);
  }

  // Blobs that are beside each other in a stroke of a digit
  function strokes() {
    const id = new Map(), out = [];
    for (const c of held) {
      if (id.has(c)) continue;
      const g = [c];
      id.set(c, out.length);
      for (let h = 0; h < g.length; h++) for (const n of NB4[g[h]]) if (held.has(n) && !id.has(n)) { id.set(n, out.length); g.push(n); }
      out.push(g);
    }
    return out;
  }

  // Fluid that has to get from a full blob to a short one some way off goes one neighbour at a time: the first pair
  // along the way, counting from the full end, that is uneven enough. from/to: the blob at one end, a test for the other.
  function step(v, V, from, isEnd, fromIsDonor, floor) {
    const prev = new Map([[from, -1]]), q = [from];
    for (let h = 0; h < q.length; h++) {
      const c = q[h];
      if (c !== from && isEnd(c)) {
        const path = [c];
        for (let x = c; prev.get(x) >= 0;) path.push(x = prev.get(x));
        if (fromIsDonor) path.reverse();            // donor first
        for (let i = 0; i + 1 < path.length; i++) {
          const a = path[i], b = path[i + 1];
          if (v[a] >= 0.9 * V && v[a] - v[b] >= 0.3 * V && (v[a] + v[b]) / 2 >= floor && (v[b] < o.lowFraction * V || (v[a] + v[b]) / 2 <= 1.85 * V)) return [a, b];
        }
      }
      for (const n of NB4[c]) if (held.has(n) && !prev.has(n)) { prev.set(n, c); q.push(n); }
    }
    return null;
  }

  // the free cell a full blob can best hand some of itself to, preferably an open one below
  function spare(r, taken) {
    let best = -1, bestScore = Infinity;
    for (const n of NB4[r]) {
      if (rowOf(n) >= LOW || held.has(n) || target.has(n) || taken.has(n)) continue;
      // (between two lit blobs the halves would stay joined)
      if (NB4[n].some(m => m !== r && held.has(m))) continue;
      let score = rowOf(n) > rowOf(r) ? -0.5 : rowOf(n) < rowOf(r) ? 0.5 : 0;
      for (const m of NB8[n]) if (m !== r && held.has(m)) score += 0.5;
      if (score < bestScore) { bestScore = score; best = n; }
    }
    return best;
  }

  function shares(v, V, groups) {
    const taken = new Set(), free = c => !taken.has(c);
    const take = (a, b, why) => {
      if (!free(a) || !free(b)) return;
      // a pair that would not budge last time is not worth a third go
      const key = a * NMAG + b, was = pairs.get(key), diff = v[a] - v[b];
      const stuck = was && now - was.t < 30 && diff > 0.75 * was.diff ? was.stuck + 1 : 0;
      if (stuck >= 2) return;
      pairs.set(key, { t: now, diff, stuck });
      share(a, b, taken, stuck);
      spend(why, held.has(b) ? 'balance' : 'split');
      note(held.has(b) ? 'balance' : 'split', a, b);
    };
    for (const g of groups) {
      const surplus = g.reduce((s, c) => s + v[c] - V, 0);
      // sharing that leaves both short is only worth it if the stroke has the fluid it needs; else fetch some
      const floor = (surplus > -0.4 * V ? 0.45 : o.lowFraction) * V;
      // feed the short ones from whoever has more than a blob's worth
      for (const p of g.filter(c => v[c] < o.lowFraction * V && ready(c)).sort((a, b) => v[a] - v[b])) {
        const edge = step(v, V, p, c => v[c] > V, false, floor);
        if (edge) take(edge[0], edge[1], p);
      }
      // and relieve the overfull ones along the stroke
      for (const r of g.filter(c => v[c] > o.highFraction * V && ready(c)).sort((a, b) => v[b] - v[a])) {
        // far too much on the bottom stroke: that can be tipped out directly, which is quicker than passing it on
        if (v[r] > 2.2 * V && rowOf(r) === LOW - 1 && free(r) && free(r + COLS)) { bleed(r, taken); spend(r, 'split'); note('split', r, r + COLS); continue; }
        const edge = step(v, V, r, c => v[c] < 1.1 * V, true, floor);
        if (edge) take(edge[0], edge[1], r);
      }
      // too much for the stroke as a whole: tip the excess out wherever there is room to, fullest blob first
      if (surplus <= 0.6 * V || !g.some(c => v[c] > o.highFraction * V)) continue;
      for (const r of g.filter(c => v[c] > 1.15 * V && ready(c) && !taken.has(c)).sort((a, b) => v[b] - v[a])) {
        if (rowOf(r) === LOW - 1 && !taken.has(r + COLS)) { bleed(r, taken); spend(r, 'split'); note('split', r, r + COLS); break; }
        const out = spare(r, taken);
        if (out >= 0) { take(r, out, r); break; }
      }
    }
    // a drop left lying just above the pool is taken back by a tap of the coil under it (measured: without that it
    // stays there, held by the far field of the digit above; and a coil on the drop itself would scoop up the pool)
    for (let c = (BOTTOM - 1) * COLS; c < BOTTOM * COLS; c++) {
      if (held.has(c) || v[c] <= o.strayVolume || !ready(c) || !free(c) || !free(c + COLS)) continue;
      operate([c + COLS], [[0.5, [[c + COLS, o.sinkCurrent * (1 + 0.4 * Math.min(2, tries[c]))]]]], null, taken);
      spend(c, 'sweep');
      note('sweep', c, c + COLS);
    }
    return taken;
  }

  // Where should a droplet go: the nearest way through unlit cells into a held blob that wants it, or the pool.
  // Passing lit blobs costs extra, as they tend to swallow it.
  function destination(from, amount, room, V, notTo) {
    const big = amount > 0.35 * V;
    const beside = c => NB4[c].reduce((n, m) => n + (held.has(m) ? 1 : 0), 0);
    const dist = new Map([[from, 0]]), open = new Heap();
    open.push(0, from);
    let best = null, bestCost = Infinity;
    const offer = (to, cost) => { if (cost < bestCost) { bestCost = cost; best = to; } };
    while (open.size) {
      const c = open.pop(), d = dist.get(c);
      if (d > bestCost + 8) break;
      // a big piece that nobody nearby is short of goes back to the pool; a droplet joins a neighbour if it can
      if (rowOf(c) >= LOW - 1) offer(-1, d + (big ? 2 : 3));
      for (const n of NB4[c]) {
        if (held.has(n)) {
          if (n === notTo) continue;                // not straight back where it has just come from
          const have = room.get(n), starved = have < o.lowFraction * V;
          if (big ? have < 0.85 * V && have + amount <= 1.3 * V && d < 6 : have + amount <= 1.3 * V)
            offer(n, d + 1 - (big && starved ? 5 : 0) + have / V);      // a droplet goes the shortest way: long trips fail
        } else {
          if (rowOf(n) >= LOW) continue;
          const nd = d + 1 + 0.6 * beside(n);
          if (nd < (dist.get(n) ?? Infinity)) { dist.set(n, nd); open.push(nd, n); }
        }
      }
    }
    return best;
  }

  function sweeps(v, V, room, taken) {
    const amount = c => v[c];
    const stray = [];
    // (not the row on top of the pool: a coil there scoops up far more than it was sent for)
    for (let i = 0; i < (BOTTOM - 1) * COLS; i++) if (!held.has(i) && !taken.has(i) && v[i] > o.strayVolume && ready(i)) stray.push(i);
    stray.sort((a, b) => amount(b) - amount(a));
    // neighbouring droplets are one job: the biggest goes now, and the next look finds what is left
    const grouped = new Set(), list = [];
    for (const c of stray) {
      if (grouped.has(c)) continue;
      for (const n of NB8[c]) grouped.add(n);
      // below the digits there is only one place for it to go
      const to = rowOf(c) >= LOW ? -1 : destination(c, v[c], room, V, parked.get(c));
      if (to === null) continue;
      const small = v[c] < 0.5 * V, wait = parked.has(c) ? 0 : 1 + Math.min(2, tries[c]);      // a stubborn one is given longer to gather
      if (to >= 0) room.set(to, room.get(to) + v[c]);
      list.push(to < 0 ? { kind: 'drop', from: c, to: -1, small, wait, sweep: true }
        : { kind: 'move', from: c, to, small, wait, sweep: true });
      spend(c, 'sweep');
      note('sweep', c, to);
      if (list.length >= 8) break;
    }
    parked.clear();
    return list;
  }

  // the last resort: draw from the pool, only for a stroke that is short of fluid as a whole
  function lifts(v, V, room, groups, taken, anyway) {
    const draws = [];
    for (const g of groups) {
      if (g.some(c => taken.has(c))) continue;
      let short = g.reduce((s, c) => s + V - room.get(c), 0);
      for (const c of g.filter(c => target.has(c) && room.get(c) < o.lowFraction * V && ready(c)).sort((a, b) => v[a] - v[b])) {
        if (short < 0.4 * V && !anyway || draws.length >= 4) break;
        short -= V;
        draws.push(c);
      }
    }
    for (const c of draws) { spend(c, 'lift'); note('lift', c, c); }
    stats.topUps += draws.length;
    draws.sort((a, b) => rowOf(a) - rowOf(b));
    // a draw that came up short before is made harder
    return draws.map(c => ({ kind: 'lift', from: -1, to: c, topUp: true, boost: 1 + 0.12 * Math.min(2, tries[c] - 1) }));
  }

  // one round at a time: even out between neighbours first; else carry droplets where they are wanted and
  // fetch whatever is still missing
  function closedLoop(v) {
    if (now - quietSince < o.settleTime) return;
    const V = o.volumePerBlob, groups = strokes();
    for (const c of held) if (v[c] >= o.lowFraction * V && v[c] <= o.highFraction * V && now - lastSpent[c] > 8) tries[c] = 0;
    const taken = shares(v, V, groups);
    const room = new Map([...held].map(c => [c, v[c]]));
    const moves = sweeps(v, V, room, taken);
    let draws = lifts(v, V, room, groups, taken);
    // nothing else left to try: a short cell is fed from the pool even if its stroke has enough somewhere
    if (!taken.size && !moves.length && !draws.length) draws = lifts(v, V, room, groups, taken, true);
    if (!moves.length && !draws.length) return;
    const kept = new Set(held);
    const list = [...moves, ...relay(draws, kept)];
    for (const c of [...held]) if (!kept.has(c)) held.delete(c);
    start(list, kept);
    // what can be done at once is: a trip that would cross a sharing in progress waits for the next round
    if (!taken.size) return;
    jobs = jobs.filter(j => {
      if (j.kind === 'move' && !j.sweep || !j.path.some(c => taken.has(c))) return true;
      const c = j.sweep ? j.from : j.to;
      tries[c]--; budget++; stats.repairs.total--; stats.repairs[j.sweep ? 'sweep' : 'lift']--;
      return false;
    });
  }

  const ease = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
  const put = (c, v) => { if (v > want[c]) want[c] = v; };

  // resting level of the pool now, mm: what has left it is no longer part of it
  function poolLevel(volumes) {
    let out = 0;
    if (volumes) for (let i = 0; i < BOTTOM * COLS; i++) out += volumes[i];
    else out = (held.size + jobs.filter(j => j.kind !== 'lift').length) * o.volumePerBlob;
    return PARAMS.poolHeight - out / (W * POOL_FILL);
  }

  // and how it stands under one column compared with the whole (row 8 cells hold about 115 mm^3 per mm of pool)
  function dip(volumes, col) {
    let all = 0, here = 0, n = 0;
    for (let c = 0; c < COLS; c++) all += volumes[BOTTOM * COLS + c] / COLS;
    for (let c = Math.max(0, col - 1); c <= Math.min(COLS - 1, col + 1); c++, n++) here += volumes[BOTTOM * COLS + c];
    return (here / n - all) / (115 * SCALE * POOL_FILL / 8.2);
  }

  function update(dt, volumes) {
    dt = Math.min(Math.max(dt || 0, 0), 0.1);
    now += dt;
    budget = Math.min(o.budget, budget + o.refill * dt);
    if (volumes) seen = volumes;
    if (jobs.length) T += dt;
    want.fill(0);
    state.carriers.length = 0;
    const liftDur = Math.ceil(o.liftTime / hop - 1e-6) * hop;
    let live = 0;
    for (const j of jobs) {
      const n = j.path.length - 1, p = phase(j);
      if (p >= n && T >= j.s0 * hop) {
        if (j.kind !== 'drop') hold(j.to);
        quietSince = now;
        continue;
      }
      jobs[live++] = j;
      let at = -1, next = -1, u = 0;
      if (p < 0) {
        if (j.kind !== 'lift') put(j.from, j.sweep ? o.carryCurrent : o.holdCurrent);
        else if (p * hop >= -liftDur) {
          // latched when the draw begins
          j.draw ??= (j.boost ?? 1) * o.drawGain * drawCurrent(poolLevel(volumes) + (volumes ? o.dipGain * dip(volumes, colOf(j.path[0])) : 0));
          put(j.path[0], j.draw); at = next = j.path[0];
        }
      } else {
        const i = Math.floor(p);
        u = p - i; at = j.path[i]; next = j.path[i + 1];
        if (at === next) put(at, o.carryCurrent);
        else {
          // near-hard switch: while both coils are on the blob is torn in two
          put(next, o.carryCurrent * ease(u / o.riseBy));
          put(at, (j.kind === 'lift' && i === 0 ? j.draw ?? drawCurrent(poolLevel(volumes)) : o.carryCurrent) * (1 - ease((u - o.fallFrom) / (o.fallBy - o.fallFrom))));
        }
      }
      if (at >= 0) {
        const near = u < 0.5 ? at : next;
        state.carriers.push({
          r: rowOf(near), c: colOf(near), from: at, to: next, u, kind: j.kind, dest: j.to,
          lifting: p < 0, tier: j.tier, id: j.order,
        });
      }
    }
    jobs.length = live;
    for (const c of held) {
      // gentle trim of a starving blob
      const low = volumes && volumes[c] < 0.75 * o.volumePerBlob && now - heldSince[c] > 2;
      put(c, low ? o.holdCurrent * 1.12 : o.holdCurrent);
    }
    for (const c of parked.keys()) put(c, o.holdCurrent);
    for (const p of ops) {
      p.t += dt;
      for (const c of p.dim) want[c] = Math.min(want[c], o.dimCurrent);
      let end = 0, on = null;
      for (const [dur, set] of p.phases) { end += dur; if (!on && p.t < end) on = set; }
      if (on) for (const [c, I] of on) want[c] = I;
      else {
        // (its coil must not blink off between the move ending and the blob being parked)
        if (p.park) { parked.set(...p.park); want[p.park[0]] = o.holdCurrent; }
        quietSince = now;
        p.done = true;
      }
    }
    ops = ops.filter(p => !p.done);
    const step = o.slew * dt;
    for (let i = 0; i < NMAG; i++) {
      const d = want[i] - currents[i];
      currents[i] += d > step ? step : d < -step ? -step : d;
    }
    state.moving = live > 0 || ops.length > 0;
    if (!state.moving && volumes) closedLoop(volumes);
    return currents;
  }

  return {
    options: o, state, stats, currents, update,
    setTime(str, { instant = false } = {}) {
      const next = timeCells(str);
      state.time = str.trim();
      retarget(next, instant);
    },
    /** cells: iterable of indices or {r,c}, or a boolean/0-1 array of length COLS*ROWS. */
    setPattern(cells, { instant = false } = {}) {
      let list = [...cells];
      if (list.length === NMAG && list.every(v => v === 0 || v === 1 || v === true || v === false)) {
        list = list.flatMap((v, i) => v ? [i] : []);
      }
      state.time = null;
      retarget(new Set(list.map(v => typeof v === 'number' ? v : v.r * COLS + v.c)
        .filter(i => Number.isInteger(i) && i >= 0 && i < NMAG)), instant);
    },
    targetCells: () => [...target],
    jobs: () => jobs,
  };
}
