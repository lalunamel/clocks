// Water on a tilted plate, as round bodies. No DOM, no GPU: node can run it for hours.
//   drops: free beads. Rain lands, touching drops merge, heavy ones slide down and shed small ones.
//   nodes: the water held by the wettable strokes, a chain of beads along each stroke. Beads that touch grow a
//          neck (link.b) and then level their volumes, so a row of beads becomes one fat ridge.
// Volume unit: a free drop of radius r holds r^3. World height is 1000.
import { layout, resample } from './digits.js';

const CELL = 44, RMAX = 30;
export const NODE_K = 0.34;                 // a held bead of radius r holds NODE_K r^3 (flatter than a free drop)
export const RAIN = 110;                    // drops per second on a 1600 x 1000 plate

export function createPlate(W, H, time, seed = 1) {
  let s = seed >>> 0 || 1;
  const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  const L = layout(time, W, H), half = L.half;
  const nodes = [], links = [];
  const addNode = (x, y, R) => nodes.push({ x, y, R, full: NODE_K * R * R * R, v: 0, r: 0, ox: 0, oy: 0, nb: [] }) - 1;
  const link = (i, j) => {
    if (i === j || nodes[i].nb.some(l => l.i === j || l.j === j)) return;
    const l = { i, j, b: 0 }; links.push(l); nodes[i].nb.push(l); nodes[j].nb.push(l);
  };
  for (const line of L.lines) {
    let prev = -1;
    for (const [x, y] of resample(line, half * 0.8)) {
      let at = nodes.findIndex(n => Math.hypot(n.x - x, n.y - y) < half * 0.5);
      if (at < 0) at = addNode(x, y, half);
      if (prev >= 0) link(prev, at);
      prev = at;
    }
  }
  // water never lies perfectly even: the strokes swell and narrow a little, fuller at ends and crossings
  const wave = (x, y) => Math.sin(x * 0.019 + y * 0.009 + seed % 7) * 0.6 + Math.sin(y * 0.024 - x * 0.012 + seed % 11) * 0.4;
  for (const n of nodes) {
    const ends = n.nb.length === 1 ? 1.14 : n.nb.length > 2 ? 1.16 : 1;
    n.R = half * ends * (1 + 0.13 * wave(n.x, n.y));
    n.x += half * 0.07 * wave(n.y, n.x); n.y += half * 0.07 * wave(n.x + 190, n.y);
    n.full = NODE_K * n.R ** 3;
  }
  for (const [x, y] of L.dots) addNode(x, y, half * 1.35);

  // nearest stroke node of any point, from a coarse grid of buckets
  const NB = half * 2, near = new Map();
  nodes.forEach((n, i) => {
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      const k = (Math.floor(n.x / NB) + a) * 4096 + Math.floor(n.y / NB) + b;
      (near.get(k) || near.set(k, []).get(k)).push(i);
    }
  });
  const nearest = (x, y) => {
    let best = -1, bd = 1e18;
    for (const i of near.get(Math.floor(x / NB) * 4096 + Math.floor(y / NB)) || []) {
      const d = (nodes[i].x - x) ** 2 + (nodes[i].y - y) ** 2; if (d < bd) { bd = d; best = i; }
    }
    return best < 0 ? null : { i: best, d: Math.sqrt(bd) };
  };

  let drops = [];
  const stats = { t: 0, rained: 0, gone: 0, evaporated: 0, landed: 0, spills: 0 };
  const makeDrop = (x, y, r) => ({ x, y, V: r * r * r, r, vx: 0, vy: 0, rc: 13 + 6 * rnd(), held: false,
    sliding: false, free: 0, shed: 0, m: null, gone: false, phase: rnd() * 6.3 });
  const rate = RAIN * W * H / 1.6e6;
  let carry = 0, grid = new Map(), spillClock = 0;

  const insert = d => { const k = Math.floor(d.x / CELL) * 4096 + Math.floor(d.y / CELL); (grid.get(k) || grid.set(k, []).get(k)).push(d); };

  // b joins a: volume, momentum and place by volume; the two old outlines are kept a moment so a neck shows
  function merge(a, b) {
    if (b.V > a.V) [a, b] = [b, a];
    const V = a.V + b.V, w = b.V / V, x = a.x + (b.x - a.x) * w, y = a.y + (b.y - a.y) * w;
    if (b.r > 3.5) a.m = { ax: a.x - x, ay: a.y - y, ar: a.r, bx: b.x - x, by: b.y - y, br: b.r, t: 0 };
    a.vx += (b.vx - a.vx) * w; a.vy += (b.vy - a.vy) * w;
    a.x = x; a.y = y; a.V = V; a.r = Math.cbrt(V); a.free = Math.min(a.free, b.free);
    b.gone = true;
    return a;
  }

  function touchAll(d) {
    const cx = Math.floor(d.x / CELL), cy = Math.floor(d.y / CELL);
    for (let i = cx - 1; i <= cx + 1; i++) for (let j = cy - 1; j <= cy + 1; j++) for (const o of grid.get(i * 4096 + j) || []) {
      if (o === d || o.gone || d.gone) continue;
      const rr = (d.r + o.r) * 0.92, dx = o.x - d.x, dy = o.y - d.y;
      if (dx * dx + dy * dy < rr * rr) d = merge(d, o);
    }
    return d;
  }

  function give(d, i) {            // a bead hands its water to a stroke node
    const n = nodes[i];
    if (n.v < 1) { n.ox = d.x - n.x; n.oy = d.y - n.y; }
    else { const w = d.V / (n.v + d.V); n.ox += (d.x - n.x - n.ox) * w * 0.5; n.oy += (d.y - n.y - n.oy) * w * 0.5; }
    n.v += d.V; d.gone = true;
  }

  function land(dt) {
    carry += rate * dt;
    while (carry >= 1) {
      carry -= 1;
      const u = rnd(), r = 3.6 + 3.5 * rnd() + 11 * u * u * u * u;
      const d = makeDrop(rnd() * W, rnd() * (H + 60) - 60, r);
      stats.rained += d.V; stats.landed++;
      drops.push(d); insert(d); touchAll(d);
    }
  }

  function moveDrops(dt) {
    for (const d of drops) {
      if (d.gone) continue;
      if (d.m && (d.m.t += dt / 0.22) >= 1) d.m = null;
      d.free -= dt;
      const c = d.free > 0 ? null : nearest(d.x, d.y);
      const n = c && nodes[c.i];
      d.held = !!n && c.d < n.R * 1.25 + d.r * 0.4;
      if (d.held) {
        // wettable ground: the bead stops, creeps in toward the middle of the stroke and joins what is there
        const want = n.R * 0.42, k = c.d > want ? Math.min(1, dt * 5) * (c.d - want) / c.d : 0;
        d.x += (n.x - d.x) * k; d.y += (n.y - d.y) * k;
        d.vx *= Math.exp(-dt * 14); d.vy *= Math.exp(-dt * 14);
        d.x += d.vx * dt; d.y += d.vy * dt; d.sliding = false;
        if (d.r > n.R * 0.5 || (n.r > 1 && Math.hypot(d.x - n.x - n.ox, d.y - n.y - n.oy) < n.r + d.r * 0.7)) give(d, c.i);
        continue;
      }
      // the plate leans: a drop heavier than its contact line can hold runs down, faster the bigger it is
      const push = 1 - (d.rc / d.r) ** 2;
      if (!d.sliding && push > 0) { d.sliding = true; d.shed = d.r * (1 + 2 * rnd()); }
      if (d.sliding) {
        const target = push > -0.25 ? 560 * Math.max(push + 0.12, 0) : 0;
        // the path wanders with the unevenness of the surface
        const side = Math.sin(d.y * 0.031 + d.phase) * 0.55 + Math.sin(d.y * 0.083 + d.x * 0.05) * 0.45;
        const k = Math.min(1, dt * 7);
        d.vy += (target - d.vy) * k; d.vx += (side * target * 0.3 - d.vx) * k;
        d.x += d.vx * dt; d.y += d.vy * dt;
        d.shed -= Math.abs(d.vy) * dt;
        if (d.shed < 0 && d.r > 9) {
          const r = 2.6 + 2.4 * rnd(), V = r * r * r;
          if (d.V > V * 3) {
            d.V -= V; d.r = Math.cbrt(d.V);
            const t = makeDrop(d.x + (rnd() - 0.5) * d.r * 0.5, d.y - d.r - r - 1, r);
            drops.push(t);
          }
          d.shed = d.r * (1.4 + 2.2 * rnd());
        }
        if (target === 0 && d.vy < 6) { d.sliding = false; d.vx = d.vy = 0; d.rc = Math.max(d.rc, d.r * 1.06); }
      }
      if (d.y - d.r > H || d.x < -40 || d.x > W + 40) { d.gone = true; stats.gone += d.V; }
    }
  }

  function moveNodes(dt) {
    for (const n of nodes) n.r += (Math.min(n.R, Math.cbrt(n.v / NODE_K)) - n.r) * Math.min(1, dt * 9);
    for (const l of links) {
      const a = nodes[l.i], b = nodes[l.j];
      const d = Math.hypot(a.x + a.ox - b.x - b.ox, a.y + a.oy - b.y - b.oy);
      const touch = a.v > 1 && b.v > 1 && a.r + b.r > d * 0.96;
      const spread = a.v > a.full || b.v > b.full;          // a full bead runs on along the stroke
      l.b = Math.max(0, Math.min(1, l.b + dt * (touch || spread ? 2.4 : -3)));
      if (l.b > 0) {
        const q = (a.v - b.v) * Math.min(0.2, dt * 2.6 * l.b);
        a.v -= q; b.v += q;
      }
    }
    const settle = Math.exp(-dt * 0.6);
    for (const n of nodes) {
      // joined beads draw into the middle of the stroke
      const joined = n.nb.reduce((m, l) => Math.max(m, l.b), 0);
      const k = settle * Math.exp(-dt * joined * 3);
      n.ox *= k; n.oy *= k;
    }
    // too full: a drop squeezes out under the stroke and runs away
    spillClock -= dt;
    if (spillClock < 0) {
      spillClock = 0.12;
      let worst = null;
      for (const n of nodes) if (n.v > n.full * 1.3 && (!worst || n.v / n.full + n.y / H > worst.v / worst.full + worst.y / H)) worst = n;
      if (worst) {
        const V = Math.min(worst.v - worst.full, 7000), r = Math.cbrt(V);
        if (r > 13) {
          worst.v -= V;
          const d = makeDrop(worst.x + (rnd() - 0.5) * worst.R, worst.y + worst.R * 0.6, r);
          d.V = V; d.free = 1e9; d.sliding = true; d.vy = 40; d.rc = 11; d.shed = r * 3;
          drops.push(d); stats.spills++;
        }
      }
    }
  }

  function step(dt) {
    stats.t += dt;
    for (const d of drops) if (!d.gone) {
      // slow evaporation, strongest on the smallest
      const V = d.V - dt * 2.2 * d.r;
      stats.evaporated += d.V - Math.max(V, 0);
      d.V = Math.max(V, 0); d.r = Math.cbrt(d.V);
      if (d.r < 2.2) { d.gone = true; stats.evaporated += d.V; }
    }
    for (const n of nodes) { const e = Math.min(n.v, dt * (0.6 * n.r + 0.06 * Math.max(0, n.v - n.full))); n.v -= e; stats.evaporated += e; }
    grid = new Map();
    for (const d of drops) if (!d.gone) insert(d);
    land(dt);
    moveDrops(dt);
    moveNodes(dt);
    grid = new Map();
    for (const d of drops) if (!d.gone) insert(d);
    for (const d of drops) if (!d.gone) touchAll(d);
    drops = drops.filter(d => !d.gone);
    plate.drops = drops;
  }

  // every round body as a tapered capsule: x0 y0 r0 h0  x1 y1 r1 h1
  function shapes(out) {
    let n = 0;
    const put = (x0, y0, r0, h0, x1, y1, r1, h1) => { if (n + 8 <= out.length) { out[n++] = x0; out[n++] = y0; out[n++] = r0; out[n++] = h0; out[n++] = x1; out[n++] = y1; out[n++] = r1; out[n++] = h1; } };
    let slid = 0; const trails = plate.trails;
    for (const d of drops) {
      const H1 = d.r * 0.62;
      if (d.m) {
        const e = d.m.t * d.m.t * (3 - 2 * d.m.t), m = d.m;
        const ax = d.x + m.ax * (1 - e), ay = d.y + m.ay * (1 - e), bx = d.x + m.bx * (1 - e), by = d.y + m.by * (1 - e);
        const ar = m.ar + (d.r - m.ar) * e, br = m.br + (d.r - m.br) * e;
        const neck = Math.min(ar, br) * (0.45 + 0.55 * e);
        put(ax, ay, ar, ar * 0.62, ax, ay, ar, ar * 0.62);
        put(bx, by, br, br * 0.62, bx, by, br, br * 0.62);
        put(ax, ay, neck, neck * 0.62, bx, by, neck, neck * 0.62);
      } else if (d.sliding && d.vy > 20) {
        const k = Math.min(d.vy * 0.00009, 0.05);
        put(d.x, d.y, d.r, H1, d.x - d.vx * k, d.y - d.vy * k, d.r * 0.55, H1 * 0.4);
      } else put(d.x, d.y, d.r, H1, d.x, d.y, d.r, H1);
      if (d.sliding && d.vy > 8 && slid + 5 <= trails.length) {
        // the film is laid along the whole way come since the last picture
        trails[slid++] = d.tx ?? d.x; trails[slid++] = d.ty ?? d.y; trails[slid++] = d.x; trails[slid++] = d.y; trails[slid++] = d.r * 0.62;
        d.tx = d.x; d.ty = d.y;
      } else d.tx = d.ty = undefined;
    }
    plate.trailCount = slid / 5;
    const high = m => m.r * 0.56 * (1 + 0.28 * Math.min(1, Math.max(0, m.v / m.full - 0.75)));
    for (const a of nodes) if (a.r > 1.5) put(a.x + a.ox, a.y + a.oy, a.r, high(a), a.x + a.ox, a.y + a.oy, a.r, high(a));
    for (const l of links) if (l.b > 0.02) {
      const a = nodes[l.i], b = nodes[l.j], g = Math.sqrt(l.b * l.b * (3 - 2 * l.b)), m = Math.min(a.r, b.r);
      // the neck opens from nothing to the full width of the smaller bead
      const w = g * (0.35 + 0.65 * l.b);
      put(a.x + a.ox, a.y + a.oy, m * w, high(a) * m / (a.r || 1) * w, b.x + b.ox, b.y + b.oy, m * w, high(b) * m / (b.r || 1) * w);
    }
    return n / 8;
  }

  const water = () => drops.reduce((a, d) => a + d.V, 0) + nodes.reduce((a, n) => a + n.v, 0);
  const fill = () => nodes.reduce((a, n) => a + Math.min(1, n.v / n.full), 0) / nodes.length;
  const plate = { W, H, time, layout: L, nodes, links, drops, stats, step, shapes, water, fill, trails: new Float32Array(5 * 600), trailCount: 0 };
  return plate;
}
