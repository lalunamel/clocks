// Freeform mode: the user switches coils by hand. This holds the wanted coil currents, ramps the real ones towards them,
// turns pointer strokes into switched magnets and draws the hover ring. It never touches the fluid.
import { COLS, ROWS, NMAG, PITCH, SCALE, POLE_Z, magX, magY } from './config.js';

const TAU = 0.035;       // s, coil ramp: about 0.1 s to settle
const STEP = 3;          // css px between samples along a stroke, well under the smallest projected magnet pitch
const RING_R = 6 * SCALE;   // mm, the pole radius

/** Magnet whose cell (half a pitch either way) holds the point (mm) on the plane of the pole faces, or -1. */
export function magnetAt(x, y) {
  const c = Math.round(x / PITCH + (COLS - 1) / 2), r = Math.round((ROWS - 1) / 2 - y / PITCH);
  return c >= 0 && c < COLS && r >= 0 && r < ROWS ? r * COLS + c : -1;
}

/** hit(clientX, clientY) -> magnet index or -1 */
export function createFreeform({ hit, ring, onChange = () => {} }) {
  const coils = new Float32Array(NMAG), currents = new Float32Array(NMAG);
  const paths = ring.querySelectorAll('path');
  let stroke = null, drawn = '';

  function paint(i) {
    if (i < 0 || stroke.before.has(i)) return;
    stroke.before.set(i, coils[i]);
    coils[i] = stroke.on ? api.brush : 0;
    onChange();
  }
  function lineTo(x, y) {
    const n = Math.max(1, Math.ceil(Math.hypot(x - stroke.x, y - stroke.y) / STEP));
    for (let k = 1; k <= n; k++) paint(hit(stroke.x + (x - stroke.x) * k / n, stroke.y + (y - stroke.y) * k / n));
    stroke.x = x; stroke.y = y;
  }

  const api = {
    coils, currents, brush: 1,
    get stroke() { return stroke; },
    /** Starts a stroke if there is a magnet under the pointer. The first magnet decides whether it paints on or off. */
    begin(e) {
      const i = hit(e.clientX, e.clientY);
      if (i < 0) return false;
      stroke = { id: e.pointerId, x: e.clientX, y: e.clientY, on: !(coils[i] > 0), before: new Map() };
      paint(i);
      return true;
    },
    move(e) {
      if (stroke?.id !== e.pointerId) return false;
      for (const s of e.getCoalescedEvents?.() ?? []) lineTo(s.clientX, s.clientY);
      lineTo(e.clientX, e.clientY);
      return true;
    },
    end(e) { if (!e || stroke?.id === e.pointerId) stroke = null; },
    revert() {
      if (!stroke) return;
      for (const [i, v] of stroke.before) coils[i] = v;
      stroke = null;
      onChange();
    },
    clear() { stroke = null; coils.fill(0); onChange(); },
    update(dt) {
      const k = 1 - Math.exp(-dt / TAU);
      for (let i = 0; i < NMAG; i++) {
        const d = coils[i] - currents[i];
        currents[i] = Math.abs(d) < 0.004 ? coils[i] : currents[i] + d * k;
      }
      return currents;
    },
    /** Outline magnet i (-1: none). project(x, y, z) -> [css x, css y] | null */
    showRing(i, project) {
      let d = '';
      if (i >= 0) {
        const x = magX(i % COLS), y = magY((i / COLS) | 0);
        for (let k = 0; k < 28; k++) {
          const a = k / 28 * 2 * Math.PI, p = project(x + RING_R * Math.cos(a), y + RING_R * Math.sin(a), POLE_Z);
          if (!p) { d = ''; break; }
          d += `${k ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`;
        }
        if (d) d += 'Z';
      }
      if (d === drawn) return;
      drawn = d;
      for (const path of paths) path.setAttribute('d', d);
      ring.dataset.magnet = d ? i : '';
    },
  };
  return api;
}
