// The page clock. One cycle a minute: rain, rest, dry. Live, it shows the time and a new cycle begins on the minute
// (the first one starts from a fresh sheet). With a chosen time it shows that; faster, the minutes race.
import { context, fit } from './gl.js';
import { createPaperSim } from './paper-sim.js';
import { createRain, CYCLE, DRY_FROM } from './page-rain.js';
import { createPaperRender } from './page-render.js';
import { controls } from './ui.js';

const canvas = document.getElementById('c'), gl = context(canvas), R = createPaperRender(gl);
const q = new URLSearchParams(location.search), hold = q.has('hold');
const ROWS = +q.get('grid') || 500, DT = 1 / 60;
let sim, rain, W = 1600, t = 0, length = CYCLE, fade = 1, endsAt = Infinity;
const H = 1000;
let seed = +q.get('seed') || (Math.random() * 1e9) | 0;

// how easily water runs through each texel: clumps, and fibres lying every way
function fibres(w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d'); x.fillStyle = 'rgb(150,150,150)'; x.fillRect(0, 0, w, h);
  let s = 12345;
  const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  for (let i = 0; i < w * h / 900; i++) {
    const v = rnd() < 0.5 ? 40 : 255;
    const g = x.createRadialGradient(0, 0, 0, 0, 0, 1); g.addColorStop(0, `rgba(${v},${v},${v},.45)`); g.addColorStop(1, `rgba(${v},${v},${v},0)`);
    x.save(); x.translate(rnd() * w, rnd() * h); x.scale(3 + rnd() * 9, 3 + rnd() * 9); x.fillStyle = g; x.fillRect(-1, -1, 2, 2); x.restore();
  }
  x.lineCap = 'round';
  for (let i = 0; i < w * h / 70; i++) {
    const v = rnd() < 0.45 ? 40 : 255, a = rnd() * 6.3, l = 3 + rnd() * 11, px = rnd() * w, py = rnd() * h;
    x.strokeStyle = `rgba(${v},${v},${v},.38)`; x.lineWidth = 0.8 + rnd();
    x.beginPath(); x.moveTo(px, py); x.quadraticCurveTo(px + Math.cos(a + 0.5) * l * 0.5, py + Math.sin(a + 0.5) * l * 0.5, px + Math.cos(a) * l, py + Math.sin(a) * l); x.stroke();
  }
  return new Uint8Array(x.getImageData(0, 0, w, h).data);
}

const ui = controls({ onTime: () => begin(true), onAgain: () => begin(true) });
const later = (str, m) => { const [a, b] = str.split(':').map(Number), n = (a * 60 + b + m) % 1440; return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`; };

// A new cycle. fresh: a new sheet; otherwise the old rings stay, faintly.
function begin(fresh) {
  if (fresh) {
    sim?.free();
    sim = createPaperSim(gl, W, H, ROWS, fibres);
  } else fade = 0.55;
  t = 0; length = CYCLE;
  if (ui.live) {
    ui.time = ui.now(); ui.sync(ui.time);
    if (ui.speed === 1) {
      // end on a minute: the next one if it leaves time to read, else the one after
      const left = 60 - (Date.now() / 1000) % 60;
      length = left >= 35 ? left : left + 60;
    }
  }
  // on the wall clock, when this cycle should be over (a hidden window stops the steps, not the minutes)
  endsAt = ui.live && ui.speed === 1 && !hold ? Date.now() + length * 1000 : Infinity;
  seed = q.get('seed') ? +q.get('seed') : (Math.random() * 1e9) | 0;
  rain = createRain(W, H, ui.time, seed, length - (CYCLE - DRY_FROM));
}

function step() {
  const count = rain.step(t, DT);
  const dryFrom = length - (CYCLE - DRY_FROM);
  // slow drying while it rains, then the sun: the whole sheet is dry by the end of the cycle
  const dry = t < dryFrom ? 0.00004 : 0.00022 + 0.0009 * Math.max(0, (t - dryFrom) / (length - dryFrom));
  sim.step(rain.data, count, dry, 1, fade);
  fade = 1; t += DT;
  // the next minute: the same live time if it is on the clock's own pace, the minute after when racing
  if (t >= length) {
    const next = ui.live && ui.speed > 1 ? later(ui.time, 1) : null;
    begin(false);
    if (next) { ui.time = next; ui.sync(next); rain = createRain(W, H, next, seed); }
  }
}

function resize() {
  if (!fit(canvas, 1.25)) return;
  const w = Math.round(1000 * canvas.clientWidth / canvas.clientHeight);
  R.resize(w, H);
  if (!sim || Math.abs(w - W) > 2) { W = w; begin(true); }
}
resize();

let last = performance.now(), acc = 0;
function frame(now) {
  acc += Math.min(0.2, Math.max(0, (now - last) / 1000)) * ui.speed; last = now;
  resize();
  if (ui.live && ui.speed === 1 && Date.now() > endsAt + 5000) begin(false);
  let n = 0;
  for (; acc >= DT && n < 16; n++) { step(); acc -= DT; }
  if (n === 16) acc = 0;
  R.draw(sim, rain.beads);
  requestAnimationFrame(frame);
}
window.clock = {
  advance(seconds) {
    for (let i = 1; i <= Math.round(seconds * 60); i++) { step(); if (i % 600 === 0) gl.finish(); }
    R.draw(sim, rain.beads); gl.finish();
    return { t: +t.toFixed(1), time: ui.time, ...sim.stats(), error: gl.getError() };
  },
  perf(frames = 120) {
    const px = new Uint8Array(4), sync = () => (gl.bindFramebuffer(gl.FRAMEBUFFER, null), gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px));
    sync(); const t0 = performance.now();
    for (let i = 0; i < frames; i++) { step(); R.draw(sim, rain.beads); sync(); }
    return { ms: +((performance.now() - t0) / frames).toFixed(2), canvas: canvas.width + 'x' + canvas.height, grid: sim.w + 'x' + sim.h };
  },
};
if (hold) R.draw(sim, rain.beads); else requestAnimationFrame(frame);
