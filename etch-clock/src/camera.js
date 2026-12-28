// A camera that only moves when it is dragged, with a little glide.
import { CENTRE_Y } from './meshes.js';
const HOME = { az: 0.40, el: 0.075, zoom: 1 }, FOV = 24 * Math.PI / 180, AIM = [0, CENTRE_Y - 6, -20];
const sub = (a, b) => a.map((x, i) => x - b[i]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], unit = a => a.map(x => x / Math.hypot(...a));
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

export function createCamera(el) {
  const now = { ...HOME }, want = { ...HOME }, held = new Map(); let pinch = 0;
  el.addEventListener('pointerdown', e => { held.set(e.pointerId, [e.clientX, e.clientY]); el.setPointerCapture(e.pointerId); pinch = 0; });
  el.addEventListener('pointermove', e => {
    const p = held.get(e.pointerId); if (!p) return;
    if (held.size === 1) { want.az = clamp(want.az - (e.clientX - p[0]) * 0.004, -1.1, 1.1); want.el = clamp(want.el + (e.clientY - p[1]) * 0.003, 0.0, 0.7); }
    p[0] = e.clientX; p[1] = e.clientY;
    if (held.size === 2) { const [a, b] = [...held.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) want.zoom = clamp(want.zoom * d / pinch, 0.7, 4); pinch = d; }
  });
  for (const k of ['pointerup', 'pointercancel']) el.addEventListener(k, e => { held.delete(e.pointerId); pinch = 0; });
  el.addEventListener('wheel', e => { e.preventDefault(); want.zoom = clamp(want.zoom * Math.exp(-e.deltaY * 0.0012), 0.7, 4); }, { passive: false });
  el.addEventListener('dblclick', () => Object.assign(want, HOME));
  const eye = aspect => {
    const r = 400 / 0.655 / 2 / Math.tan(FOV / 2) / Math.min(1, aspect * 0.95) / now.zoom, c = Math.cos(now.el);
    return [AIM[0] + r * c * Math.sin(now.az), Math.max(AIM[1] + r * Math.sin(now.el), 8), AIM[2] + r * c * Math.cos(now.az)];
  };
  return {
    set(v) { Object.assign(now, v); Object.assign(want, v); }, eye,
    /** Returns true while the view is still moving. */
    advance(dt) {
      let moving = false; const k = 1 - Math.exp(-dt * 11);
      for (const i in now) { const d = want[i] - now[i]; if (Math.abs(d) > 1e-5) { now[i] += d * k; moving = true; } else now[i] = want[i]; }
      return moving;
    },
    matrix(aspect) {                                                 // reversed depth, column major
      const e = eye(aspect), z = unit(sub(e, AIM)), x = unit(cross([0, 1, 0], z)), y = cross(z, x), t = 1 / Math.tan(FOV / 2), n = 20, sx = t / aspect;
      const row = [[...x.map(v => v * sx), -dot(x, e) * sx], [...y.map(v => v * t), -dot(y, e) * t], [0, 0, 0, n], [-z[0], -z[1], -z[2], dot(z, e)]];
      return new Float32Array([0, 1, 2, 3].flatMap(c => row.map(r => r[c])));
    },
  };
}
