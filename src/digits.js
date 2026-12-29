// Rounded digit skeletons in a box 0.62 wide, 1 tall (y down), and their layout in tank units (height = 1).
const W = 0.62;
const arc = (cx, cy, rx, ry, a0, a1) => {
  const n = Math.max(4, Math.ceil(Math.abs(a1 - a0) / 18));
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = (a0 + (a1 - a0) * i / n) * Math.PI / 180;
    return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
  });
};
const quad = (p, c, q) => Array.from({ length: 13 }, (_, i) => {
  const t = i / 12;
  return [0, 1].map(k => (1 - t) ** 2 * p[k] + 2 * t * (1 - t) * c[k] + t * t * q[k]);
});

const six = [arc(.31, .71, .27, .27, 0, 360), quad([.50, .03], [.05, .22], [.04, .71])];
const GLYPHS = [
  [arc(.31, .5, .28, .48, 0, 360)],
  [[[.20, .16], [.37, .02], [.37, .98]]],
  [[...arc(.31, .28, .27, .26, 185, 392), [.05, .98], [.60, .98]]],
  [arc(.29, .26, .26, .24, 198, 450), arc(.29, .74, .29, .24, 270, 522)],
  [[[.46, .98], [.46, .02], [.02, .70], [.61, .70]]],
  [[[.55, .02], [.11, .02], [.07, .47]], [[.07, .47], ...arc(.29, .67, .30, .31, 232, 512)]],
  six,
  [[[.03, .02], [.58, .02], [.21, .98]]],
  [arc(.31, .26, .235, .24, 0, 360), arc(.31, .74, .28, .25, 0, 360)],
  six.map(s => s.map(([x, y]) => [W - x, 1 - y])),
];

// Returns { segs: [[x0,y0,x1,y1]], half: stroke half width, strokes: [polyline] }
export function layout(hh, mm, aspect, fill = 0.88) {
  const stacked = aspect < 0.95, gap = 0.30, colon = 0.52;
  const h = stacked ? Math.min(0.34, aspect * (fill - 0.04) / (2 * W + gap))
    : Math.min(0.50, aspect * fill / (4 * W + 2 * gap + colon));
  const strokes = [];
  const put = (d, x, y) => { for (const s of GLYPHS[d]) strokes.push(s.map(([u, v]) => [x + u * h, y + v * h])); };
  const digits = [Math.floor(hh / 10), hh % 10, Math.floor(mm / 10), mm % 10];
  if (stacked) {
    const x = aspect / 2 - (2 * W + gap) * h / 2, top = 0.5 - h * 1.17;
    digits.forEach((d, i) => put(d, x + (i % 2) * (W + gap) * h, top + (i < 2 ? 0 : h * 1.34)));
  } else {
    const xs = [0, W + gap, 2 * W + gap + colon, 3 * W + 2 * gap + colon];
    const x = aspect / 2 - (4 * W + 2 * gap + colon) * h / 2, y = 0.5 - h / 2;
    digits.forEach((d, i) => put(d, x + xs[i] * h, y));
    const cx = x + (2 * W + gap + colon / 2) * h;
    for (const v of [0.32, 0.68]) strokes.push([[cx, y + v * h], [cx, y + v * h + 0.001]]);
  }
  const segs = [];
  for (const s of strokes) for (let i = 1; i < s.length; i++) segs.push([...s[i - 1], ...s[i]]);
  return { segs, strokes, half: h * 0.058 };
}
