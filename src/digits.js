// Digit skeletons (smooth curves in a 1 x 1.75 box) and the layout of a time on a world of a given size.
// Pure data and maths: used by both clocks and by the node tests.
const F = [
  'M.5 0C.9 0 1 .3 1 .62L1 1.13C1 1.45 .9 1.75 .5 1.75C.1 1.75 0 1.45 0 1.13L0 .62C0 .3 .1 0 .5 0',
  'M.2 .4L.64 0L.64 1.75',
  'M.04 .42C.1 .13 .3 0 .52 0C.82 0 .98 .22 .98 .48C.98 .72 .84 .9 .6 1.11L.03 1.75L1 1.75',
  'M.07 .2C.2 .05 .35 0 .52 0C.8 0 .95 .2 .95 .43C.95 .68 .75 .84 .4 .84C.8 .84 1 1.03 1 1.29C1 1.58 .8 1.75 .5 1.75C.3 1.75 .14 1.68 .03 1.54',
  'M.76 1.75L.76 0L0 1.22L1 1.22',
  'M.92 0L.13 0L.07 .82C.2 .72 .36 .68 .52 .68C.82 .68 1 .9 1 1.2C1 1.55 .78 1.75 .48 1.75C.3 1.75 .14 1.68 .03 1.55',
  'M.82 .05C.46 .1 .16 .4 .06 .93M.02 1.19C.02 .88 .23 .69 .51 .69C.8 .69 1 .91 1 1.21C1 1.53 .8 1.75 .51 1.75C.22 1.75 .02 1.53 .02 1.19',
  'M0 0L1 0C.7 .55 .44 1.05 .36 1.75',
  'M.5 0C.76 0 .92 .18 .92 .42C.92 .66 .76 .83 .5 .83C.24 .83 .08 .66 .08 .42C.08 .18 .24 0 .5 0M.5 .83C.8 .83 1 1.02 1 1.29C1 1.56 .8 1.75 .5 1.75C.2 1.75 0 1.56 0 1.29C0 1.02 .2 .83 .5 .83',
];
F[9] = F[6].replace(/([\d.]+) ([\d.]+)/g, (_, x, y) => `${+(1 - x).toFixed(3)} ${+(1.75 - y).toFixed(3)}`);

// path -> list of polylines
function flatten(d) {
  const out = []; let cur, p;
  for (const [, cmd, args] of d.matchAll(/([MLC])([^MLC]*)/g)) {
    const n = args.trim().split(/\s+/).map(Number);
    if (cmd === 'M') { p = [n[0], n[1]]; cur = [p]; out.push(cur); }
    else if (cmd === 'L') { p = [n[0], n[1]]; cur.push(p); }
    else {
      const a = p;
      for (let i = 1; i <= 24; i++) {
        const t = i / 24, u = 1 - t;
        cur.push([0, 1].map(k => u * u * u * a[k] + 3 * u * u * t * n[k] + 3 * u * t * t * n[k + 2] + t * t * t * n[k + 4]));
      }
      p = [n[4], n[5]];
    }
  }
  return out;
}

export function parseTime(str) {
  const m = /^(\d{1,2}):(\d\d)$/.exec(str.trim());
  return m && +m[1] < 24 && +m[2] < 60 ? [m[1].padStart(2, '0'), m[2]] : null;
}

/** Strokes of 'HH:MM' on a W x H world: polylines in world units, the two colon dots, and the stroke half-width. */
export function layout(str, W, H) {
  const [hh, mm] = parseTime(str);
  const DW = 0.60, GAP = 0.2, COLON = 0.42;              // in digit heights
  const total = 4 * DW + 2 * GAP + COLON;
  const Dh = Math.min(W * 0.88 / total, H * 0.62);
  const s = Dh / 1.75, x0 = (W - total * Dh) / 2, y0 = (H - Dh) / 2;
  const xs = [0, DW + GAP, 2 * DW + GAP + COLON, 3 * DW + 2 * GAP + COLON].map(v => x0 + v * Dh);
  const lines = [];
  [...hh, ...mm].forEach((c, i) => {
    const dx = xs[i] + (DW * Dh - s) / 2;
    for (const l of flatten(F[+c])) lines.push(l.map(([x, y]) => [dx + x * s, y0 + y * s]));
  });
  const cx = x0 + (2 * DW + GAP + COLON / 2) * Dh;
  return { lines, dots: [[cx, y0 + 0.31 * Dh], [cx, y0 + 0.69 * Dh]], half: Dh * 0.061, Dh };
}

/** Points spaced about `step` apart along a polyline. */
export function resample(line, step) {
  const len = [0];
  for (let i = 1; i < line.length; i++) len.push(len[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
  const L = len[len.length - 1], n = Math.max(1, Math.round(L / step)), out = [];
  for (let k = 0, i = 1; k <= n; k++) {
    const s = L * k / n;
    while (i < line.length - 1 && len[i] < s) i++;
    const t = (s - len[i - 1]) / (len[i] - len[i - 1] || 1);
    out.push([line[i - 1][0] + t * (line[i][0] - line[i - 1][0]), line[i - 1][1] + t * (line[i][1] - line[i - 1][1])]);
  }
  return out;
}
