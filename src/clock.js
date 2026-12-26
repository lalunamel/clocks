// Clock controller: drives coil currents only. The fluid does whatever physics makes it do.
// Pure JS (no DOM, no GPU) so it can be unit tested in node.
import { COLS, ROWS, NMAG, W, DEPTH, PARAMS } from './config.js';

const FONT = [
  '111101101101111', '010110010010111', '111001111100111', '111001111001111', '101101111001001',
  '111100111001111', '111100111101111', '111001001001001', '111101111101111', '111101111001111',
];
const DIGIT_COL = [1, 5, 11, 15];
const COLON = [2 * COLS + 9, 4 * COLS + 9];
const BOTTOM = ROWS - 1;                   // row just above the pool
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
function drawCurrent(level) {
  let i = 1;
  while (i < DRAW.length - 1 && level > DRAW[i][0]) i++;
  const [a, b] = [DRAW[i - 1], DRAW[i]];
  return a[1] + (b[1] - a[1]) * Math.max(0, Math.min(1, (level - a[0]) / (b[0] - a[0])));
}

/** '12:34', ' 9:05' or '9:05' (blank leading digit) -> Set of magnet indices. */
export function timeCells(str) {
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(str);
  if (!m) throw new Error(`bad time "${str}"`);
  const digits = m[1].padStart(2, ' ') + m[2];
  const out = new Set(COLON);
  for (let d = 0; d < 4; d++) {
    if (digits[d] === ' ') continue;
    const g = FONT[+digits[d]];
    for (let k = 0; k < 15; k++) if (g[k] === '1') out.add((1 + ((k / 3) | 0)) * COLS + DIGIT_COL[d] + (k % 3));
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
function plan(jobs, kept, liftSteps, stagger) {
  const occ = new Uint8Array(HORIZON * NMAG);      // moving carriers
  const lastUse = new Int32Array(NMAG).fill(-10);
  const parkedFrom = new Int32Array(NMAG).fill(HORIZON);
  const waiting = new Set(jobs.filter(j => j.kind !== 'lift').map(j => j.from)); // unplanned sources
  for (const c of kept) parkedFrom[c] = 0;
  const lit = (c, k) => k >= parkedFrom[c] || waiting.has(c);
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
    const L = job.kind === 'lift' ? liftSteps : 0;
    const h = c => job.kind === 'drop' ? BOTTOM - rowOf(c)
      : Math.abs(rowOf(c) - rowOf(job.to)) + Math.abs(colOf(c) - colOf(job.to));
    const sources = job.kind === 'lift'
      ? Array.from({ length: COLS }, (_, c) => BOTTOM * COLS + c).filter(c => c !== job.to)
      : [job.from];
    // bounded search, so a hopeless tier fails fast and clearance is relaxed instead of queueing for ages
    const direct = job.kind === 'move' ? h(job.from) : BOTTOM - rowOf(job.kind === 'drop' ? job.from : job.to);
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
        const id = s * NMAG + c, cost = (s - minStart - L) * 0.9;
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
      const done = job.kind === 'drop' ? rowOf(c) === BOTTOM : c === job.to && k > lastUse[c] + 1;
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
        const isLit = n !== job.to && n !== job.from && lit(n, k + 1);
        if (isLit && tier < 3) continue;
        if (!free(n, k + 1, tier)) continue;
        let step = n === c ? 0.9 : 1;
        if (isLit) step += 50;
        for (const m of NB8[n]) {
          if (m !== job.to && m !== job.from && lit(m, k + 1)) step += (rowOf(m) === rowOf(n) || colOf(m) === colOf(n)) ? 0.35 : 0.12;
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
      const minStart = Math.round(p.order * stagger);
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
  const o = {
    volumePerBlob: 180, drawGain: 0.87, stagger: 0.35, hopTime: 0.5, holdCurrent: 0.95, carryCurrent: 1.3,
    liftTime: 1.0, slew: 80,
    // crossfade shape, as fractions of a hop: next coil is up at riseBy; the last one fades over fallFrom..1
    riseBy: 0.01, fallFrom: 0.04, fallBy: 0.07,
    // closed loop
    lowFraction: 0.45, settleTime: 2.0, lowTime: 1.2, maxTries: 2, backoff: 30, farPenalty: 3,
    ...opts,
  };
  const currents = new Float32Array(NMAG), want = new Float32Array(NMAG);
  let held = new Set();              // cells holding a blob that is not currently travelling
  let target = new Set();
  let jobs = [], T = 0, hop = o.hopTime, now = 0;
  const heldSince = new Float64Array(NMAG), lowSince = new Float64Array(NMAG).fill(-1);
  const tries = new Int32Array(NMAG), blockedUntil = new Float64Array(NMAG);
  const state = { time: null, moving: false, carriers: [] };
  const stats = { transitions: 0, topUps: 0, maxDuration: 0, duration: 0, tiers: [0, 0, 0, 0, 0] };

  const hold = c => { if (!held.has(c)) { held.add(c); heldSince[c] = now; lowSince[c] = -1; } };

  function start(list, kept) {
    hop = o.hopTime;
    const stagger = list.length > 1 ? Math.min(1, Math.max(8, list.length * o.stagger) / (list.length - 1)) : 0;
    plan(list, kept, Math.ceil(o.liftTime / hop - 1e-6), stagger);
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
      if (p < 0) { if (j.kind !== 'lift') hold(j.from); } else if (p >= n) { if (j.kind !== 'drop') hold(j.to); } else hold(j.path[Math.round(p)]);
    }
    jobs = [];
    state.carriers.length = 0;
  }

  function retarget(next, instant) {
    target = next;
    tries.fill(0); blockedUntil.fill(0);
    if (instant) {
      jobs = []; held = new Set(); state.carriers.length = 0; state.moving = false;
      for (const c of next) hold(c);
      currents.fill(0);
      for (const c of next) currents[c] = o.holdCurrent;
      return;
    }
    abort();
    const kept = new Set([...held].filter(c => next.has(c)));
    const surplus = [...held].filter(c => !next.has(c));
    const needed = [...next].filter(c => !held.has(c));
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
        row[j] = j < N ? dist[i][needed[j]] + o.farPenalty * Math.max(0, dist[i][needed[j]] - 4) : BOTTOM - rowOf(surplus[i]) + 4;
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

  function closedLoop(volumes) {
    const weak = [];
    for (const c of held) {
      if (!target.has(c)) continue;
      if (volumes[c] >= o.lowFraction * o.volumePerBlob) {
        lowSince[c] = -1;
        if (now - heldSince[c] > 2 * o.settleTime) tries[c] = 0;
        continue;
      }
      if (now - heldSince[c] < o.settleTime) continue;
      if (lowSince[c] < 0) lowSince[c] = now;
      if (now - lowSince[c] >= o.lowTime && now >= blockedUntil[c] && weak.length < 4) weak.push(c);
    }
    if (!weak.length) return;
    for (const c of weak) {
      lowSince[c] = -1;
      heldSince[c] = now;
      // bounded retries, then an exponentially growing pause: never a livelock
      if (++tries[c] >= o.maxTries) blockedUntil[c] = now + o.backoff * 2 ** Math.min(tries[c] - o.maxTries, 5);
      stats.topUps++;
    }
    weak.sort((a, b) => rowOf(a) - rowOf(b));
    const kept = new Set(held);
    const list = relay(weak.map(c => ({ kind: 'lift', from: -1, to: c, topUp: true })), kept);
    for (const c of [...held]) if (!kept.has(c)) held.delete(c);
    start(list, kept);
  }

  const ease = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
  const put = (c, v) => { if (v > want[c]) want[c] = v; };

  // resting level of the pool now, mm: what has left it is no longer part of it
  function poolLevel(volumes) {
    let out = 0;
    if (volumes) for (let i = 0; i < BOTTOM * COLS; i++) out += volumes[i];
    else out = (held.size + jobs.filter(j => j.kind !== 'lift').length) * o.volumePerBlob;
    return PARAMS.poolHeight - out / (W * (DEPTH - 1.8));
  }

  function update(dt, volumes) {
    dt = Math.min(Math.max(dt || 0, 0), 0.1);
    now += dt;
    if (jobs.length) T += dt;
    want.fill(0);
    state.carriers.length = 0;
    const liftDur = Math.ceil(o.liftTime / hop - 1e-6) * hop;
    let live = 0;
    for (const j of jobs) {
      const n = j.path.length - 1, p = phase(j);
      if (p >= n && T >= j.s0 * hop) {
        if (j.kind !== 'drop') hold(j.to);
        continue;
      }
      jobs[live++] = j;
      let at = -1, next = -1, u = 0;
      if (p < 0) {
        if (j.kind !== 'lift') put(j.from, o.holdCurrent);
        else if (p * hop >= -liftDur) {
          // latched when the draw begins
          j.draw ??= o.drawGain * drawCurrent(poolLevel(volumes));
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
      const low = volumes && volumes[c] < 0.75 * o.volumePerBlob && now - heldSince[c] > o.settleTime;
      put(c, low ? o.holdCurrent * 1.12 : o.holdCurrent);
    }
    const step = o.slew * dt;
    for (let i = 0; i < NMAG; i++) {
      const d = want[i] - currents[i];
      currents[i] += d > step ? step : d < -step ? -step : d;
    }
    state.moving = live > 0;
    if (!live && volumes) closedLoop(volumes);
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
