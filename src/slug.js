// Slug transport: the clock moves a few cells' worth of fluid at a time, held by two neighbouring
// coils. The slug advances by switching on the coil ahead and then letting go of the tail; coils of the digit that it
// passes stay on, so the fluid strings out over them. Coil currents only. No GPU, no DOM.
import { COLS, ROWS, NMAG, W, SCALE, BLOB_SCALE, DEPTH, POOL_FILL, DRAW_PRIOR, DRAW_GAIN, OLD_WETTING, PARAMS } from './config.js';
import { BOXES, POOLSIDE, DIGIT_MID, COLON, COLON_GAP, cells } from './layout.js';
import { timeCells } from './clock.js';

const BOTTOM = ROWS - 1;      // the bottom row sits in the pool; rows from POOLSIDE down are only passed through
const rowOf = i => (i / COLS) | 0, colOf = i => i % COLS;
const cheb = (a, b) => Math.max(Math.abs(rowOf(a) - rowOf(b)), Math.abs(colOf(a) - colOf(b)));
const NB4 = Array.from({ length: NMAG }, (_, i) => {
  const r = rowOf(i), c = colOf(i), a = [];
  // (sideways before down: a slug at the top of a digit turns the corner and pours along the stroke)
  if (c + 1 < COLS) a.push(i + 1);
  if (c > 0) a.push(i - 1);
  if (r + 1 < ROWS) a.push(i + COLS);
  if (r > 0) a.push(i - COLS);
  return a;
});
// Drawing a slug from the pool (dev/draw.sh, pool at 8.5 mm): [mm^3 brought up, current on the row-8 coil for the first
// half second, current of the row-7 coil that takes over]. Both matter: the row-7 coil alone can pull 1000 mm^3, and the
// yield climbs steeply, so the clock corrects what it asks for by what its own draws have brought up.
const DRAW = [[0, 0.085, 0.7], [100, 0.09, 0.78], [200, 0.09, 0.85], [330, 0.09, 0.875], [460, 0.1, 0.9], [540, 0.1, 0.95],
  [600, 0.11, 0.92], [700, 0.12, 0.7], [790, 0.12, 0.8], [1040, 0.12, 1], [1180, 0.18, 1], [1420, 0.25, 1], [1700, 0.4, 1.3]];

// Neighbours a stroke's fluid flows between, with a pole shape whose fluid does not bridge the gap the other way (a bar
// leaves 9 mm across its narrow side on the 14 mm grid): the two in the bar's long direction.
const ALONG = {
  row: NB4.map((a, i) => a.filter(n => rowOf(n) === rowOf(i))),
  column: NB4.map((a, i) => a.filter(n => colOf(n) === colOf(i))),
};

// What depends on the pole shape; a shape not listed is driven as the default is.
//   along : strokes are only made in this direction: a slug claims cells joined that way and merely hops the other gaps
//   beside: a slug climbs in the column next to the digit and comes in along the row, because every row of a digit has a
//           stroke that would take it in on the way past
//   shy   : the bar lies 1 mm from its neighbour along the row, so the strokes a slug climbs past would still take it
//           in: they are turned down to this while it does
//   slow  : hop time, in proportion.  tries, short: repairs (maxTries, shortFraction); a lone cell has no stroke to feed it
//   weakGain: draws of a fluid weaker than the clock's own (dotsBelow) are asked with this much more current
//   span  : coils holding a slug, whatever the Slug length asks: a longer train breaks apart on the way up
//   tidy  : mm^3 on an unlit cell that counts as a leftover drop (the default pole's own stray rules let these stand: a
//           bar leaves them beyond the 9 mm gap, where no stroke reaches, or off the end of one)
//   bleed : how an over-full stroke or lone cell gives fluid up (bleedJobs): at most `times`, its own coil held near
//           `hold` while the two parts draw apart
//   draw  : DRAW of its own. A bar's face is 0.4 of the default's, so at the same current it lifts far less from the pool
//           (dev/draw.sh's method, hopping the draw up to row 6; barH's in the full tank). Hops between rows need no more
//           current than the default's (the app cuts every coil off at 1.3).
const DRIVE = {
  barH: { along: 'row', bleed: { times: 2, hold: 0.85 }, tidy: 12, weakGain: 1.3, span: 2, beside: true, shy: 0.4, slow: 1.15, tries: 6, short: 0.5, fallFrom: 1, fallBy: 1.4, draw: [[0, 0.25, 1],
    [220, 0.27, 1.05], [420, 0.31, 1.3], [520, 0.35, 1.3], [740, 0.4, 1.3], [900, 0.5, 1.3], [975, 0.6, 1.3], [1060, 0.9, 1.3]] },
  barV: { along: 'column', bleed: { times: 3, hold: 1 }, tries: 5, tidy: 12, weakGain: 1.3, slow: 1.25, draw: [[0, 0.16, 0.85], [360, 0.18, 0.9], [480, 0.2, 0.9], [580, 0.22, 0.9], [650, 0.22, 1.1],
    [800, 0.25, 1.4], [1000, 0.35, 1.4], [1100, 0.4, 1.4], [1380, 0.6, 1.4]] },
};

const interp = (table, x, col) => {
  let i = 1;
  while (i < table.length - 1 && x > table[i][0]) i++;
  const [a, b] = [table[i - 1], table[i]];
  return a[col] + (b[col] - a[col]) * Math.max(0, Math.min(1, (x - a[0]) / (b[0] - a[0])));
};
const ease = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);

/** Cheapest 4-connected tree from `roots` over the cells that `cost` allows. Returns [dist, parent]. */
function tree(roots, cost) {
  const d = new Float64Array(NMAG).fill(Infinity), prev = new Int32Array(NMAG).fill(-1), done = new Uint8Array(NMAG);
  for (const r of roots) d[r] = 0;
  for (;;) {
    let c = -1;
    for (let i = 0; i < NMAG; i++) if (!done[i] && d[i] < Infinity && (c < 0 || d[i] < d[c])) c = i;
    if (c < 0) return [d, prev];
    done[c] = 1;
    for (const n of NB4[c]) {
      const nd = d[c] + cost(n, c);
      if (nd < d[n]) { d[n] = nd; prev[n] = c; }
    }
  }
}
const trace = (prev, to) => { const p = [to]; while (prev[p[0]] >= 0) p.unshift(prev[p[0]]); return p; };

// walk a connected set of cells (with backtracking), ending on `end`
function walk(set, end) {
  const seen = new Set(), out = [];
  (function visit(c) {
    seen.add(c); out.push(c);
    for (const n of NB4[c]) if (set.has(n) && !seen.has(n)) { visit(n); out.push(c); }
  })(end);
  // (reversed, it starts at the last cell reached for the first time: nothing beyond that needs a visit)
  const first = new Set();
  let last = 0;
  out.forEach((c, i) => { if (!first.has(c)) { first.add(c); last = i; } });
  return out.slice(0, last + 1).reverse();
}

function components(cells, nb = c => NB4[c]) {
  const left = new Set(cells), out = [];
  for (const c of left) {
    const g = [c];
    left.delete(c);
    for (let h = 0; h < g.length; h++) for (const n of nb(g[h])) if (left.delete(n)) g.push(n);
    out.push(g);
  }
  return out;
}

export function createSlugClock(opts = {}) {
  const o = {
    volumePerBlob: 230 * BLOB_SCALE, hopTime: 0.48 * SCALE, holdCurrent: 0.95, carryCurrent: 1.3, slew: 40,
    maxClaim: cells(5),           // cells' worth of fluid in one slug (the same length of stroke on every grid)
    span: 2,                      // coils holding a travelling slug: the one ahead and span - 1 behind
    launchGap: 0,                 // s, least time between two slugs leaving the pool
    // (the wetted floor holds the pool a little: a draw brings up less, so it is asked for with more current, and a digit
    // needs a fuller share before it is given nothing from the pool; and a quarter too much on the display is let be, since
    // each drain sets the coils going again; ?wetting=old: as before)
    drawTime: 0.5, drawGain: DRAW_GAIN * (OLD_WETTING ? 1 : 1.03), drawYield: DRAW_PRIOR, fetchCurrent: 0.65, maxExcess: OLD_WETTING ? 0.12 : 0.25, drainRounds: 2, drainTakes: 2, drainHeads: [1, 0.65, 0.08],
    reuse: OLD_WETTING ? 0.7 : 0.75, minReuse: OLD_WETTING ? 0.55 : 0.6,
    fallFrom: 0.75, fallBy: 1.15,  // tail release, as fractions of a hop
    level: 0.45, levelLow: 0.62, levelHigh: 1.2,   // coil trim that evens out the fluid along a stroke
    // how fast the coil trim follows (1/s) once the slugs are done; while they move it is 5
    restRate: 1,
    settleTime: 1.0, trimFor: 6,
    // bars: a stroke or lone cell over bleedOver of its share gives fluid up, down to about bleedTo (bleedJobs), no bleed
    // beginning more than bleedFor s after the first; one under thinUnder gets more, once. Neither in a fluid with more drag
    // than thickDrag (honey), where parted fluid comes to rest between magnets as droplets
    bleedOver: 1.5, bleedTo: 1.1, bleedFor: 20, thinUnder: 0.55, thickDrag: 30, dropVolume: 3 * SCALE * SCALE, tapCurrent: 0.07, shortFraction: 0.4, strayFraction: 0.3, maxTries: 3,
    // fluid standing just above the pool (rows from POOLSIDE down): taken down after lowAge s, again after lowAgain s
    remnantVolume: 12 * SCALE * SCALE, lowAge: 1.5, lowAgain: 2.5, lowTries: 5,
    // a colon dot over this share of a magnet's fluid is evened out (see evenDots), in fluid weaker than dotsBelow (A/m,
    // the clock's own magnetic strength), at most dotTries times after each change
    dotOver: 1.8, dotsBelow: 9500, dotTries: 4,
    // a lone lit cell (a colon dot) over this many magnets' fluid is let down however little the display as a whole has
    // to spare; without it the higher maxExcess leaves an oversized dot standing on a fine grid (?wetting=old: off)
    fatDot: OLD_WETTING ? Infinity : 1.8,
    ...opts,
  };
  const currents = new Float32Array(NMAG), want = new Float32Array(NMAG), trim = new Float32Array(NMAG);
  const tries = new Uint8Array(NMAG), bled = new Uint8Array(NMAG);
  const lowSince = new Float64Array(NMAG).fill(-1), lowTried = new Uint8Array(NMAG), lowNext = new Float64Array(NMAG);
  let target = new Set(), held = new Set(), jobs = [], T = 0, hop = o.hopTime, now = 0, quietSince = 0, seen = null, taps = [];
  let landed = 0;               // when the last slug came to rest (repair taps do not count)
  let evened = 0;               // how often the colon has been evened out since the last change
  const drawn = new Set();      // pool columns drawn from, still to be tidied
  let boxes = [], rounds = 0, bledSince = Infinity;
  const topped = new Set();     // bars: strokes already given more for being thin as a whole (once each, or they would see-saw)
  let gain = o.drawYield;       // mm^3 a draw brings up per mm^3 looked up in DRAW, learnt from the draws so far
  let shape = PARAMS.magShape;  // the pole shape gain was learnt with
  const drive = () => DRIVE[PARAMS.magShape] ?? { draw: DRAW };
  const joined = c => (ALONG[DRIVE[PARAMS.magShape]?.along] ?? NB4)[c];
  const state = { time: null, moving: false, repairing: false, carriers: [] };
  const stats = { transitions: 0, topUps: 0, maxDuration: 0, duration: 0, tiers: [0], repairs: { total: 0, sweep: 0, lift: 0, drain: 0, tap: 0, dots: 0 }, events: [] };

  // groups of cells that are planned together: digit boxes for a time, connected strokes for any other pattern
  function groupsOf(set, clockFace) {
    if (!clockFace) return components(set);
    return BOXES.map(([a, b]) => [...set].filter(i => colOf(i) >= a && colOf(i) <= b)).filter(g => g.length);
  }
  // (a row or a column of a digit is a stroke of its own for a shape that only joins one way)
  const strokes = set => components(set, joined);
  // what can level with what
  const bodies = () => drive().along ? boxes.flatMap(strokes) : boxes;
  const spanOf = cells => {
    let a = COLS, b = 0;
    for (const c of cells) { a = Math.min(a, colOf(c)); b = Math.max(b, colOf(c)); }
    return [a, b];
  };

  // Follow unfilled cells on from the end of a route, turning corners, until the slug has its share
  function extend(path, unfilled, room) {
    const used = new Set(path);
    let claims = path.filter(c => unfilled.has(c)).length;
    while (claims < room) {
      const c = path[path.length - 1];
      const n = joined(c).find(n => unfilled.has(n) && !used.has(n));
      if (n === undefined) break;
      path.push(n); used.add(n); claims++;
    }
    return path;
  }
  const claimsOf = (path, unfilled, room) => {
    const out = new Set();
    // one unbroken stretch at the far end: fluid left across a gap would not level with the rest
    for (let i = path.length - 1; i >= 0 && out.size < room; i--) {
      if (out.size && !joined(path[i]).includes(path[i + 1]) && path[i] !== path[i + 1]) break;
      if (unfilled.has(path[i])) out.add(path[i]); else if (out.size) break;
    }
    return out;
  };

  // Cut a set of cells into unbroken chains of one slug each, highest first, side branches before the trunk
  function chains(need) {
    const left = new Set(need), out = [], deg = c => joined(c).reduce((n, m) => n + (left.has(m) ? 1 : 0), 0);
    while (left.size) {
      let c = [...left].sort((x, y) => rowOf(x) - rowOf(y) || deg(x) - deg(y))[0];
      const chain = [c];
      left.delete(c);
      while (chain.length < o.maxClaim) {
        const n = joined(c).filter(n => left.has(n)).sort((x, y) => deg(x) - deg(y))[0];
        if (n === undefined) break;
        chain.push(c = n); left.delete(n);
      }
      out.push(chain);
    }
    // a cell left on its own is visited as a detour by the slug that passes beside it
    for (let k = out.length - 1; k >= 0; k--) {
      if (out[k].length > 1) continue;
      const [s] = out[k];
      const host = out.find((h, m) => m !== k && h.length <= o.maxClaim && h.some(c => joined(c).includes(s)));
      if (!host) continue;
      const at = host.findIndex(c => joined(c).includes(s));
      host.splice(at + 1, 0, s, ...(at + 1 < host.length ? [host[at]] : []));
      out.splice(k, 1);
    }
    // and two lone cells one above the other (the colon) are one slug's work, too: it drops the lower one in passing
    for (let k = out.length - 1; k > 0; k--) {
      if (out[k].length > 1) continue;
      const host = out.slice(0, k).find(h => h.length === 1 && colOf(h[0]) === colOf(out[k][0]) && rowOf(out[k][0]) - rowOf(h[0]) === COLON_GAP);
      if (!host || !joined(host[0]).includes(host[0] + COLS)) continue;
      for (let r = 1; r < COLON_GAP; r++) host.push(host[0] + r * COLS);
      host.push(out[k][0]);
      out.splice(k, 1);
    }
    return out;
  }

  // Routes from the pool that fill `need` (a Set), one slug per chain
  function liftJobs(need, kept, span) {
    const [a, b] = span, roots = [], used = new Map(), out = [];
    const beside = drive().beside ? 1 : 0, left = Math.max(0, a - beside), right = Math.min(COLS - 1, b + beside);
    for (let c = left; c <= right; c++) roots.push(BOTTOM * COLS + c);
    for (const chain of chains(need)) {
      const own = new Set(chain.filter(c => need.has(c)));
      const [d, prev] = tree(roots, (n, from) => {
        if (colOf(n) < left || colOf(n) > right || rowOf(n) === BOTTOM) return Infinity;
        // near the pool only straight up: anything else drags the pool along
        if (rowOf(from) >= POOLSIDE && n !== from - COLS) return Infinity;
        // slugs of one digit take different columns where they can, so as to rise together
        // (beside: every cell of the picture is a stroke to keep out of, whatever this call is filling)
        const stroke = kept.has(n) || need.has(n) || (beside && target.has(n));
        return (beside && stroke && !own.has(n) ? 8 : stroke || colOf(n) < a || colOf(n) > b ? 1 : 1.3) + (n === from + COLS ? 0.8 : 0) + (rowOf(n) === POOLSIDE ? 1.5 * (used.get(colOf(n)) ?? 0) : 0);
      });
      // come in at whichever end is cheaper to reach
      const ends = [chain, [...chain].reverse()].filter(c => d[c[0]] < Infinity);
      if (!ends.length) continue;
      const cost = c => d[c[0]] + 3 * (trace(prev, c[0]).filter(x => own.has(x)).length - 1);
      const best = ends.sort((x, y) => cost(x) - cost(y))[0], path = trace(prev, best[0]).concat(best.slice(1));
      const col = colOf(path[0]);
      used.set(col, (used.get(col) ?? 0) + 1);
      out.push({ lift: true, path, claim: own, dark: new Set(), vol: own.size * o.volumePerBlob });
    }
    return out;
  }

  // Dark cells that still hold fluid: roll it up into a slug and pour it where it is now wanted, or let it go
  function gatherJobs(dark, need, kept, span, volumes) {
    const out = [], V = o.volumePerBlob;
    const open = n => colOf(n) >= span[0] - 1 && colOf(n) <= span[1] + 1 && rowOf(n) < BOTTOM;
    const cost = n => !open(n) ? Infinity : kept.has(n) ? 3 : need.has(n) ? 1 : 1.3;
    for (const comp of components(dark)) {
      for (let at = 0; at < comp.length; at += o.maxClaim + 1) {
        const part = new Set(comp.slice(at, at + o.maxClaim + 1));
        const piece = components(part)[0];
        const set = new Set(piece);
        const amount = [...set].reduce((s, c) => s + (volumes ? volumes[c] : V), 0);
        let room = Math.min(o.maxClaim + 1, Math.round(amount / V));
        // leave from the cell nearest to where the fluid is wanted (or nearest the pool)
        const [near] = tree(need.size && room ? [...need] : piece.map(c => Math.min(BOTTOM - 1, rowOf(c) + cells(4)) * COLS + colOf(c)), cost);
        const exit = [...set].sort((x, y) => near[x] - near[y])[0];
        const path = walk(set, exit), claim = new Set();
        if (need.size && room > 0) {
          const [d, prev] = tree([exit], cost);
          const first = [...need].sort((x, y) => d[x] - d[y])[0];
          if (d[first] < Infinity) {
            const way = extend(trace(prev, first), need, room);
            for (const c of claimsOf(way, need, room)) { claim.add(c); need.delete(c); }
            path.push(...way.slice(1));
            room -= claim.size;
          }
        }
        if (room > 0 || !claim.size) {
          // the surplus goes down until gravity can have it
          let c = path[path.length - 1];
          while (rowOf(c) < POOLSIDE - 1) {
            const below = c + COLS;
            if (kept.has(below) || need.has(below)) break;
            path.push(c = below);
          }
        }
        for (let i = 1; i < path.length; i++) if (path[i] === path[i - 1]) path.splice(i--, 1);
        out.push({ lift: false, path, claim, dark: set, vol: amount });
        for (const c of piece) part.delete(c);
        for (const c of part) if (!set.has(c)) comp.push(c);
      }
    }
    return out;
  }

  // Departure steps: one after another, never so close that two slugs would run together
  function schedule(list) {
    const occ = [];               // step -> [[cell, job]]
    const cellsAt = (j, k) => {
      const i = k - j.s0;
      if (i < -1 || i >= j.path.length - 1) return [];
      if (i < 0) return j.lift ? [j.path[0]] : [];
      return j.path.slice(Math.max(0, i - Math.max(0, (drive().span ?? o.span) - 2)), i + 2);
    };
    const gap = Math.ceil(o.launchGap / hop - 1e-6);
    let nextLift = 0;
    for (const j of list) {
      const first = j.lift ? Math.max(1, nextLift) : 0;
      for (j.s0 = first; j.s0 < first + cells(40); j.s0++) {
        let clear = true;
        for (let k = j.s0 - 1; clear && k < j.s0 + j.path.length - 1; k++) {
          for (const c of cellsAt(j, k)) {
            for (const q of [k - 1, k, k + 1]) if (occ[q]?.some(d => cheb(c, d) <= (q === k ? 1 : 0))) { clear = false; break; }
            if (!clear) break;
          }
        }
        if (clear) break;
      }
      for (let k = Math.max(0, j.s0 - 1); k < j.s0 + j.path.length - 1; k++) (occ[k] ??= []).push(...cellsAt(j, k));
      if (j.lift && gap > 0) nextLift = j.s0 + gap;
    }
  }

  // several groups take turns, so that all digits rise at once
  const interleave = lists => {
    const out = [];
    for (let i = 0; lists.some(l => i < l.length); i++) for (const l of lists) if (i < l.length) out.push(l[i]);
    return out;
  };

  function start(list) {
    hop = o.hopTime * (drive().slow ?? 1);
    schedule(list);
    jobs = list;
    T = 0;
    let end = 0;
    for (const j of jobs) end = Math.max(end, (j.s0 + j.path.length - 1) * hop);
    stats.duration = end;
    stats.maxDuration = Math.max(stats.maxDuration, end);
    state.moving = jobs.length > 0;
  }

  // Where the fluid of an interrupted plan is now
  function abort() {
    for (const j of jobs) {
      const i = Math.floor(T / hop - j.s0);
      if (i < 0) { for (const c of j.dark) held.add(c); continue; }
      const at = Math.min(j.path.length - 1, i + 1);
      held.add(j.path[at]);
      for (let k = 0; k < at; k++) if (j.claim.has(j.path[k])) held.add(j.path[k]);
    }
    jobs = []; taps = []; lowSince.fill(-1);
    state.carriers.length = 0;
  }

  function retarget(next, instant, clockFace) {
    target = next;
    boxes = groupsOf(next, clockFace);
    tries.fill(0); bled.fill(0); topped.clear(); bledSince = Infinity; lowTried.fill(0); evened = 0;
    state.repairing = false;
    rounds = 0;
    abort();
    quietSince = landed = now;
    if (instant) {
      held = new Set(next); seen = null; state.moving = false;
      currents.fill(0); trim.fill(0);
      for (const c of next) currents[c] = o.holdCurrent;
      return;
    }
    // go by what is really there
    const volumes = seen;
    if (volumes) for (let i = 0; i < POOLSIDE * COLS; i++) {
      if (volumes[i] > 0.6 * o.volumePerBlob) held.add(i);
      else if (volumes[i] < 0.3 * o.volumePerBlob) held.delete(i);
    }
    const kept = new Set([...held].filter(c => next.has(c)));
    const dark = new Set([...held].filter(c => !next.has(c)));
    const need = new Set([...next].filter(c => !kept.has(c)));
    held = new Set(kept);
    if (!dark.size && !need.size) { state.moving = false; return; }
    stats.transitions++;
    if (volumes) stats.events.push(`change need ${need.size} dark ${dark.size}=${Math.round([...dark].reduce((s, c) => s + volumes[c], 0))} kept ${kept.size}=${Math.round([...kept].reduce((s, c) => s + volumes[c], 0))} above ${Math.round(volumes.slice(0, (BOTTOM - 1) * COLS).reduce((s, x) => s + x, 0))} target ${next.size * o.volumePerBlob}`);
    // share of fluid on the display over what this picture wants
    const excess = volumes ? volumes.slice(0, (BOTTOM - 1) * COLS).reduce((s, x) => s + x, 0) / (o.volumePerBlob * next.size || 1) - 1 : 0;
    const lists = [];
    const clockBoxes = clockFace ? BOXES : groupsOf(new Set([...next, ...dark]), false).map(spanOf);
    const done = new Set();
    for (const span of clockBoxes) {
      const inside = set => new Set([...set].filter(c => !done.has(c) && colOf(c) >= span[0] && colOf(c) <= span[1]));
      const n = inside(need), d = inside(dark), k = inside(kept);
      for (const c of [...n, ...d]) done.add(c);
      const fluid = volumes ? [...k, ...d].reduce((s, c) => s + volumes[c], 0) : 0, cells = k.size + n.size;
      // The total regulates itself here: a digit that already holds its share is not given more from the pool; cells
      // next to its strokes are simply switched on and the surplus flows into them. With too much on the display, that
      // comes first, so that what is going dark finds no taker and is let down to the pool.
      const enough = fluid >= Math.max(o.minReuse, o.reuse - Math.max(0, excess - 0.1)) * o.volumePerBlob * cells;
      const spread = lit => {
        for (let grew = true; grew;) {
          grew = false;
          for (const c of n) if (joined(c).some(m => lit.has(m))) { n.delete(c); lit.add(c); held.add(c); grew = true; }
        }
      };
      if (enough && excess > 0.1) spread(k);
      const list = gatherJobs(d, n, k, span, volumes);
      if (enough) spread(new Set([...k, ...list.flatMap(j => [...j.claim])]));
      if (n.size) list.push(...liftJobs(n, new Set([...k, ...list.flatMap(j => [...j.claim])]), span));
      if (list.length) lists.push(list);
    }
    // cells outside every box (left over from another pattern)
    const rest = new Set([...dark].filter(c => !done.has(c)));
    if (rest.size) lists.push(gatherJobs(rest, new Set(), kept, [0, COLS - 1], volumes));
    start(interleave(lists));
  }

  // is a slug at, or about to reach, this cell or the one under it?
  const busy = c => jobs.some(j => {
    const n = j.path.length - 1, i = Math.floor(T / hop - j.s0);
    if (i < -2 || i >= n) return false;
    for (let k = Math.max(0, i - (drive().span ?? o.span)); k <= Math.min(n, i + 2); k++) if (cheb(j.path[k], c) <= 1 || cheb(j.path[k], c + COLS) <= 1) return true;
    return false;
  });

  // Fluid left standing above the pool, where no coil is wanted: the far field of the lit digits can hold any amount of it
  // there, against what little gravity it has in its carrier. The coil under it (and each one below that, in turn) pulls
  // it down into the pool and lets go. Unlike the other repairs this does not wait for the slugs: it keeps away from them.
  function sweepLow(v) {
    const V = o.volumePerBlob;
    for (let c = POOLSIDE * COLS; c < BOTTOM * COLS; c++) {
      // (right under a stroke the cell volumes cannot tell a remnant from the stroke's own overhang; further from the pool
      // than the row next to it, a trace is left to the stray rule)
      const min = joined(c).some(n => target.has(n)) ? 0.6 * V : rowOf(c) < BOTTOM - 1 && DEPTH <= 14 ? drive().tidy ?? o.strayFraction * V : o.dropVolume;
      if (v[c] < min || target.has(c) || held.has(c) || busy(c)) { lowSince[c] = -1; continue; }
      if (lowSince[c] < 0) lowSince[c] = now;
      if (now - lowSince[c] < o.lowAge || now < lowNext[c] || lowTried[c] >= o.lowTries) continue;
      // (a trace of fluid gets a gentle tap: a real pull there would draw the pool up to meet it. Not in a deep tank,
      // where even a little stands out as a needle.)
      const real = v[c] >= o.remnantVolume || DEPTH > 14;
      const I = Math.min(1, (real ? o.fetchCurrent : o.tapCurrent) * (1 + 0.2 * lowTried[c]));
      for (let n = c + COLS, k = 0; n < NMAG; n += COLS, k++) taps.push({ c: n, delay: 0.4 * k, t: real ? 0.8 : 0.5, I });
      lowTried[c]++; lowNext[c] = now + o.lowAgain; lowSince[c] = -1;
      stats.repairs.total++; stats.repairs.tap++;
    }
  }

  // The slug that forms the colon carries both dots' fluid and drops the lower one in passing. A fluid weaker than the
  // clock's own holds together too well for that: the slug is several times what was asked, and nearly all of it ends up in
  // the upper dot, which has no stroke to share it with. The coil between the two draws a bridge, which parts in the middle
  // when it lets go and leaves about half in each; what is then too much in the lower dot goes down to the pool.
  function evenDots(v) {
    if (drive().along === 'row' || PARAMS.Ms >= o.dotsBelow || COLON_GAP !== 2 || COLON.length !== 2 || evened >= o.dotTries) return false;
    const [top, bottom] = COLON, over = o.dotOver * o.volumePerBlob;
    if (!held.has(top) || !held.has(bottom)) return false;
    if (v[top] > over && v[top] > v[bottom]) taps.push({ c: top + COLS, t: 0.6, I: 1 });
    else if (v[bottom] > over) {
      const path = [bottom];
      while (rowOf(path[path.length - 1]) < BOTTOM) path.push(path[path.length - 1] + COLS);
      state.repairing = true;
      start([{ lift: false, drain: true, path, claim: new Set([bottom]), dark: new Set([bottom]), vol: v[bottom] }]);
    } else return false;
    evened++; quietSince = now; stats.repairs.total++; stats.repairs.dots++;
    return true;
  }

  // Bars: a stroke or lone cell holding well over its share gives some up. The coil off one end comes on while its own
  // is turned down, the fluid divides between the two, and the part that left is carried down into the next lit cell below,
  // or the pool. How much goes is set by the current it is held at meanwhile.
  function bleedJobs(v) {
    const V = o.volumePerBlob, row = drive().along === 'row', out = [], { times, hold: base } = drive().bleed;
    if (now - bledSince > o.bleedFor || PARAMS.drag > o.thickDrag) return out;
    for (const g of bodies()) {
      const share = g.reduce((s, c) => s + v[c], 0) / g.length / V;
      if (share <= o.bleedOver || g.some(c => bled[c] >= times)) continue;
      const ends = row ? [[g.reduce((a, b) => colOf(a) < colOf(b) ? a : b), -1], [g.reduce((a, b) => colOf(a) > colOf(b) ? a : b), 1]]
        : [[g.reduce((a, b) => rowOf(a) > rowOf(b) ? a : b), COLS]];
      for (const [end, step] of ends) {
        const n = end + step;
        if (row && (colOf(end) + step < 0 || colOf(end) + step >= COLS)) continue;
        if (target.has(n)) continue;
        const path = [end, n];
        // (a second step the same way puts a whole magnet between the two parts, so that they stay parted)
        if (row && colOf(n) + step >= 0 && colOf(n) + step < COLS && !target.has(n + step)) path.push(n + step);
        let clear = true;
        while (rowOf(path[path.length - 1]) < BOTTOM) {
          const next = path[path.length - 1] + COLS;
          // (a column of a bar is one with what is below; along a row the way down must be free of strokes)
          if (target.has(next)) { if (!row) path.push(next); else clear = false; break; }
          path.push(next);
        }
        if (!clear) continue;
        // the share that is to stay, and the current that about leaves it there
        const keep = o.bleedTo / share, hold = Math.max(0.6, Math.min(1.25, base + 0.6 * (keep - 0.3)));
        const down = rowOf(path[path.length - 1]) === BOTTOM;
        out.push({ lift: false, drain: down, path, claim: new Set(g), dark: new Set(), keep: hold, parting: row ? 2 : 1, from: end, vol: (share - o.bleedTo) * g.length * V });
        for (const c of g) bled[c]++;
        bledSince = Math.min(bledSince, now);
        stats.repairs.total++; stats.repairs.drain++;
        break;
      }
    }
    return out;
  }

  // nothing moving: fetch what a stroke is short of, and clear away what lies where it should not
  function closedLoop(v) {
    if (now - quietSince < o.settleTime || evenDots(v)) return;
    const V = o.volumePerBlob, lists = [];
    for (const g of bodies()) {
      let short = g.filter(c => v[c] < (drive().short ?? o.shortFraction) * V && tries[c] < (drive().tries ?? o.maxTries));
      const total = g.reduce((s, c) => s + v[c] - V, 0);
      // (bars: a stroke or lone cell thin as a whole gets more at its emptiest cell, and the trim is given no last word)
      const bar = drive().along, thin = bar && PARAMS.drag <= o.thickDrag && !topped.has(g[0]) && total < (o.thinUnder - 1) * g.length * V;
      if (thin) topped.add(g[0]);
      if (thin && !short.length) short = g.slice().sort((a, b) => v[a] - v[b]).slice(0, 1).filter(c => tries[c] < (drive().tries ?? o.maxTries));
      // a short cell in a stroke with fluid to spare is left to the coil trim, unless that has had its chance
      if (!short.length || (!thin && total > -0.5 * V && (now - quietSince < o.trimFor || (!bar && short.every(c => v[c] > 0.25 * V))))) continue;
      for (const c of short) { tries[c]++; stats.repairs.total++; stats.repairs.lift++; }
      stats.topUps += short.length;
      // (routes keep to the whole digit's columns, not just the stroke's)
      const whole = boxes.find(b => b.includes(g[0]));
      lists.push(liftJobs(new Set(short), new Set(g.filter(c => !short.includes(c))), spanOf(whole)));
    }
    // A digit that shrinks leaves its fluid in the strokes. Let some go: a slug leaves the bottom of a stroke and is
    // carried right into the pool, where the coil (at little current) takes it in and lets go. The stroke is one body, so
    // one drain lowers all of it.
    let over = -(1 + o.maxExcess) * V * target.size;
    for (let i = 0; i < (BOTTOM - 1) * COLS; i++) over += v[i];      // (the row above the pool holds its own humps)
    const fat = c => target.has(c) && v[c] > o.fatDot * V && NB4[c].every(n => !target.has(n)) && rowOf(c) >= DIGIT_MID;
    if (!drive().along && (over > 0 || [...target].some(fat)) && rounds < o.drainRounds && !taps.length) {
      const list = [];
      for (const g of [...boxes].sort((a, b) => b.reduce((s, c) => s + v[c] - V, 0) - a.reduce((s, c) => s + v[c] - V, 0))) {
        if ((over <= 0 || g.reduce((s, c) => s + v[c] - V, 0) < 0.5 * V) && !g.some(fat)) continue;
        const [c] = g.filter(c => rowOf(c) >= DIGIT_MID && rowOf(c) < POOLSIDE && !target.has(c + COLS) && !target.has(c + 2 * COLS) && v[c] > 0.7 * V && tries[c] < o.maxTries)
          .sort((a, b) => rowOf(b) - rowOf(a) || v[b] - v[a]);
        if (c === undefined) continue;
        const path = [c];
        while (rowOf(path[path.length - 1]) < BOTTOM) path.push(path[path.length - 1] + COLS);
        list.push({ lift: false, drain: true, path, claim: new Set([c]), dark: new Set([c]), vol: v[c] });
        tries[c]++; over -= o.drainTakes * V; stats.repairs.total++; stats.repairs.drain++;
      }
      if (list.length) { lists.push(list); rounds++; }
    }
    if (drive().along && !lists.length && !taps.length) { const bleed = bleedJobs(v); if (bleed.length) lists.push(bleed); }
    // (bars: leftover drops are seen to once nothing is being fetched or let go, so that filling is not held up)
    const stray = [], { tidy } = drive(), fetching = lists.length > 0;
    for (let i = 0; i < POOLSIDE * COLS; i++) {
      if (tidy) {
        // (on the side walls a drop sits half beyond the cell, and little of it shows)
        const least = colOf(i) === 0 || colOf(i) === COLS - 1 ? o.dropVolume : tidy * SCALE * SCALE;
        if (fetching || target.has(i) || v[i] < least || tries[i] >= o.maxTries) continue;
        tries[i]++; stats.repairs.total++; stats.repairs.sweep++;
        // (off the end of a stroke: its coil and the stroke's together make one body of the two, and it lets go first,
        // which does no harm if this was the stroke's own overhang)
        const home = joined(i).find(n => target.has(n));
        // (across the gap the stroke's coil is turned up to fetch it; the stroke below first, as gravity has it)
        const over = [i + COLS, i - COLS, ...NB4[i]].find(n => target.has(n) && NB4[i].includes(n));
        if (home === undefined && over !== undefined) taps.push({ c: over, t: 1.8, I: o.carryCurrent });
        else if (home === undefined) stray.push(i);
        // (longer at each try; gently on the drop, so as not to drag the stroke's own fluid out to it)
        else taps.push({ c: i, t: 0.6 * tries[i], I: 0.55 }, { c: home, t: 1 + 0.6 * tries[i], I: 1 });
        continue;
      }
      // (next to a stroke the cell volumes cannot tell a drop from the stroke's own overhang)
      const near = NB4[i].some(n => target.has(n) || NB4[n].some(m => target.has(m)));
      if (target.has(i) || v[i] < (near ? o.strayFraction * V : o.remnantVolume) || tries[i] >= o.maxTries) continue;
      // (fluid overhanging from a lit neighbour belongs to it)
      if (NB4[i].some(n => target.has(n)) && v[i] < 0.6 * V) continue;
      stray.push(i); tries[i]++; stats.repairs.total++; stats.repairs.sweep++;
    }
    // A draw can leave a thread standing on the pool, below what the cell volumes can tell from the pool itself: one
    // tap on each column drawn from takes it back
    for (const c of drawn) taps.push({ c: BOTTOM * COLS + c, t: 0.5, I: o.tapCurrent });
    drawn.clear();
    if (taps.length) quietSince = now;
    // (a stray with nothing lit below goes the way a drain does; others are walked out of the way first)
    const clear = c => { for (let n = c + COLS; rowOf(n) < POOLSIDE; n += COLS) if (target.has(n)) return false; return true; };
    const sink = stray.filter(c => clear(c) && !stray.includes(c - COLS)), walkers = stray.filter(c => !clear(c));
    if (sink.length) {
      lists.push(sink.map(c => {
        const path = [c];
        while (rowOf(path[path.length - 1]) < BOTTOM) path.push(path[path.length - 1] + COLS);
        return { lift: false, drain: true, path, claim: new Set(), dark: new Set([c]), vol: v[c] };
      }));
    }
    if (walkers.length) lists.push(gatherJobs(new Set(walkers), new Set(), target, [0, COLS - 1], v));
    if (!lists.length) return;
    state.repairing = true;
    start(interleave(lists));
  }

  // resting level of the pool now, mm
  function poolLevel(volumes) {
    let out = 0;
    if (volumes) for (let i = 0; i < BOTTOM * COLS; i++) out += volumes[i];
    else out = held.size * o.volumePerBlob;
    return PARAMS.poolHeight - out / (W * POOL_FILL);
  }

  // the strokes next to a slug that is climbing past them (see DRIVE)
  function passed() {
    const out = new Set(), all = strokes(held);
    for (const j of jobs) {
      const i = Math.floor(T / hop - j.s0);
      // (a bleeding slug goes down unshielded: turned down, the strokes beside it lose their own fluid)
      if (j.keep !== undefined) continue;
      // (the hop before as well: the fluid trails the coils)
      for (let k = Math.max(0, i - 1); k <= i && k + 1 < j.path.length; k++) {
        const a = j.path[k], b = j.path[k + 1];
        if (colOf(a) !== colOf(b)) continue;
        for (const g of all) if (g.some(h => Math.abs(colOf(h) - colOf(a)) === 1 && (rowOf(h) === rowOf(a) || rowOf(h) === rowOf(b)))) {
          for (const c of g) if (!j.claim.has(c)) out.add(c);
        }
      }
    }
    return out;
  }

  const put = (c, v) => { if (v > want[c]) want[c] = v; };
  const trimmed = c => Math.max(o.levelLow, Math.min(o.levelHigh, o.holdCurrent + trim[c]));

  function update(dt, volumes) {
    dt = Math.min(Math.max(dt || 0, 0), 0.1);
    now += dt;
    if (volumes) seen = volumes;
    if (jobs.length) T += dt;
    // (the pole shape was changed under the digits: what was learnt and given up with the old one says nothing)
    if (shape !== PARAMS.magShape) { shape = PARAMS.magShape; gain = o.drawYield; tries.fill(0); rounds = 0; }
    const V = o.volumePerBlob;
    // the trim: a coil with more than its stroke's average is turned down, one with less up. While slugs are moving it
    // follows the difference closely. At rest it must follow slowly: fluid answers a coil strongly and late (the volumes
    // are read back, then it has to flow), and a quick trim hunts, rocking the stroke to and fro about once a second.
    if (volumes && (jobs.length || now - landed < o.trimFor)) {
      const k = 1 - Math.exp(-dt * (jobs.length ? 5 : o.restRate));
      for (const g of bodies()) {
        const there = g.filter(c => held.has(c));
        const mean = jobs.length ? V : there.reduce((s, c) => s + volumes[c], 0) / (there.length || 1);
        for (const c of g) trim[c] += (o.level * (mean - volumes[c]) / V - trim[c]) * k;
      }
    }
    want.fill(0);
    state.carriers.length = 0;
    const d = drive(), fallFrom = d.fallFrom ?? o.fallFrom, fallBy = d.fallBy ?? o.fallBy;
    const shy = d.shy ? passed() : null;
    const giving = new Map(jobs.filter(j => j.keep !== undefined && T / hop - j.s0 >= 0 && T / hop - j.s0 < j.parting).map(j => [j.from, j.keep]));
    for (const c of held) put(c, shy?.has(c) ? d.shy : giving.get(c) ?? trimmed(c));
    let live = 0;
    for (const j of jobs) {
      const n = j.path.length - 1, p = T / hop - j.s0, i = Math.floor(p), u = p - i;
      if (p >= n) {
        for (const c of j.claim) { held.add(c); put(c, trimmed(c)); }
        quietSince = landed = now;
        continue;
      }
      jobs[live++] = j;
      // what a draw brought up, read while it is still on its own in rows 7 to 5
      if (j.draw !== undefined && !j.got && p >= 2.4 && n >= 3 && volumes) {
        j.got = true;
        const y = j.path.slice(1, 4).reduce((s, c) => s + (held.has(c) ? 0 : volumes[c]), 0);
        gain = Math.max(0.4, Math.min(3, gain * (Math.max(y, 0.2 * gain * j.asked) / (gain * j.asked)) ** 0.3));
        stats.events.push(`draw asked ${Math.round(j.asked)} got ${Math.round(y)} claim ${j.claim.size} I ${j.draw.toFixed(3)} ${j.first.toFixed(2)}`);
      }
      if (p < 0) {
        for (const c of j.dark) put(c, o.holdCurrent);
        if (j.lift && p * hop >= -o.drawTime) {
          // latched when the draw begins
          if (j.draw === undefined) {
            const k = o.drawGain * (PARAMS.Ms < o.dotsBelow ? d.weakGain ?? 1 : 1), { draw } = d;
            const vol = j.vol / gain / (SCALE * SCALE);
            drawn.add(colOf(j.path[0]));
            j.asked = vol * SCALE * SCALE; j.draw = Math.min(o.carryCurrent, k * interp(draw, vol, 1)); j.first = Math.min(o.carryCurrent, k * interp(draw, vol, 2));
          }
          put(j.path[0], j.draw);
          state.carriers.push({ r: rowOf(j.path[0]), c: colOf(j.path[0]), kind: 'lift', id: live });
        }
        continue;
      }
      const at = j.path[i], next = j.path[i + 1];
      // what is still to be picked up stays held; what has been poured stays held
      for (let k = i + 2; k <= n; k++) if (j.dark.has(j.path[k])) put(j.path[k], o.holdCurrent);
      // a longer slug: coils further back stay on, and the release happens at the last of them
      const back = (d.span ?? o.span) - 2, tailAt = back > 0 ? i - back : i;
      for (let k = Math.max(0, tailAt + 1); k < i; k++) if (rowOf(j.path[k]) < POOLSIDE) put(j.path[k], o.carryCurrent);
      for (let k = 0; k < i; k++) if (j.claim.has(j.path[k])) put(j.path[k], i < (j.parting ?? 0) ? j.keep : trimmed(j.path[k]));
      put(next, j.drain && rowOf(next) >= POOLSIDE ? o.drainHeads[Math.max(0, 2 - BOTTOM + rowOf(next))] : j.lift && i === 0 ? j.first ?? o.carryCurrent : o.carryCurrent);
      // (on a single coil, the one behind is let go as soon as the step begins)
      const off = j.keep !== undefined && i === 0 ? 1 : back < 0 ? ease(u / 0.15) : ease((u - fallFrom) / (fallBy - fallFrom));
      const tail = j.lift && i < 2 ? (i ? j.first : j.draw) ?? o.carryCurrent : o.carryCurrent;
      // (bleeding: the cell giving fluid up is held at the current latched for it while it divides)
      const stays = j.claim.has(at) ? (i < (j.parting ?? 0) ? j.keep : trimmed(at)) : 0;
      if (back > 0) {
        put(at, Math.max(stays, rowOf(at) < POOLSIDE ? o.carryCurrent : tail * (1 - off)));
        if (tailAt >= 0 && rowOf(j.path[tailAt]) < POOLSIDE) put(j.path[tailAt], o.carryCurrent * (1 - off));
      } else put(at, Math.max(stays, tail * (1 - off)));
      const near = u < 0.5 ? at : next;
      state.carriers.push({ r: rowOf(near), c: colOf(near), from: at, to: next, u, kind: j.lift ? 'lift' : 'move', id: live });
    }
    jobs.length = live;
    if (volumes) sweepLow(volumes);
    for (const p of taps) { if (p.delay > 0) p.delay -= dt; else { put(p.c, p.I); p.t -= dt; } }
    taps = taps.filter(p => p.t > 0);
    const step = o.slew * dt;
    for (let i = 0; i < NMAG; i++) {
      const d = want[i] - currents[i];
      currents[i] += d > step ? step : d < -step ? -step : d;
    }
    state.moving = live > 0;
    if (!state.moving && !taps.length && volumes) closedLoop(volumes);
    return currents;
  }

  return {
    options: o, state, stats, currents, update,
    setTime(str, { instant = false } = {}) {
      const next = timeCells(str);
      state.time = str.trim();
      retarget(next, instant, true);
    },
    setPattern(cells, { instant = false } = {}) {
      let list = [...cells];
      if (list.length === NMAG && list.every(v => v === 0 || v === 1 || v === true || v === false)) list = list.flatMap((v, i) => v ? [i] : []);
      state.time = null;
      retarget(new Set(list.map(v => typeof v === 'number' ? v : v.r * COLS + v.c).filter(i => Number.isInteger(i) && i >= 0 && i < NMAG)), instant, false);
    },
    targetCells: () => [...target],
    jobs: () => jobs,
  };
}
