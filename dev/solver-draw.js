// CPU lit normal map of a height field (mm), for the dev pages
import { NX, NY, DX } from '../src/config.js';
export function drawH(c, h, [cx, cy, span], label) {
  const g = c.getContext('2d'), W = c.width, H = c.height, img = g.createImageData(W, H), mm = span / W, L = [-.55, .6, .58];
  const at = (x, y) => { const fx = Math.min(Math.max(x / DX + NX / 2 - .5, 0), NX - 1.001), fy = Math.min(Math.max(NY / 2 - .5 - y / DX, 0), NY - 1.001), i = fx | 0, j = fy | 0, tx = fx - i, ty = fy - j, k = j * NX + i;
    return (h[k] * (1 - tx) + h[k + 1] * tx) * (1 - ty) + (h[k + NX] * (1 - tx) + h[k + NX + 1] * tx) * ty; };
  for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
    const x = cx + (px - W / 2) * mm, y = cy - (py - H / 2) * mm, v = at(x, y), k = (py * W + px) * 4;
    const cov = Math.min(Math.max((v - .08) / .12, 0), 1); let col = [225, 222, 214];
    if (cov > 0) {
      const e = DX * .7, gx = (at(x + e, y) - at(x - e, y)) / (2 * e), gy = (at(x, y + e) - at(x, y - e)) / (2 * e), n = Math.hypot(gx, gy, 1);
      const nl = Math.max((-gx * L[0] - gy * L[1] + L[2]) / n, 0), sp = Math.pow(Math.max((gx * .3 - gy * .35 + .89) / n, 0), 40);
      // grey shading plus a height tint so that relief (peaks bright) is legible from straight above
      const b = 8 + 75 * nl * nl + 80 * sp + 22 * v;
      col = col.map((q, a) => q * (1 - cov) + (b + (a === 2 ? 6 : 0)) * cov);
    }
    img.data.set([col[0], col[1], col[2], 255], k);
  }
  g.putImageData(img, 0, 0); g.fillStyle = '#000'; g.font = '11px monospace'; g.fillText(label, 3, 11);
}
