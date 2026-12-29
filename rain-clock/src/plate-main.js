import { createPlate } from './plate-sim.js';
import { context, fit } from './gl.js';
import { createRenderer } from './plate-render.js';
import { controls } from './ui.js';

const canvas = document.getElementById('c'), gl = context(canvas), R = createRenderer(gl);
const q = new URLSearchParams(location.search), hold = q.has('hold');    // hold: a test drives the clock itself
let plate, seed = +q.get('seed') || (Math.random() * 1e9) | 0;
const worldSize = () => { const a = canvas.clientWidth / canvas.clientHeight; return [Math.round(1000 * a), 1000]; };

const ui = controls({ onTime: () => restart(), onAgain: () => restart() });
function restart() {
  if (!q.get('seed')) seed = (Math.random() * 1e9) | 0;
  if (ui.live) { ui.time = ui.now(); ui.sync(ui.time); }
  plate = createPlate(...worldSize(), ui.time, seed);
  R.clearTrails();
}
function resize() {
  if (!fit(canvas, 1.5)) return;
  R.resize(...worldSize());
  if (!plate || Math.abs(plate.W - worldSize()[0]) > 2) restart();
}
resize();

let last = performance.now(), acc = 0;
function frame(t) {
  const dt = Math.min(0.2, Math.max(0, (t - last) / 1000)); last = t;
  resize();
  acc += dt * ui.speed;
  let n = 0;
  for (; acc >= 1 / 60 && n < 16; n++) { plate.step(1 / 60); acc -= 1 / 60; }
  if (n === 16) acc = 0;
  R.draw(plate, dt * ui.speed, dt);
  requestAnimationFrame(frame);
}
window.clock = {
  get plate() { return plate; },
  // tests: run `seconds` of rain and draw, trails included
  advance(seconds) {
    for (let i = 1; i <= Math.round(seconds * 60); i++) { plate.step(1 / 60); if (i % 6 === 0) R.draw(plate, 0.1); }
    R.draw(plate, 0); gl.finish();
    return { t: +plate.stats.t.toFixed(1), fill: +plate.fill().toFixed(2), drops: plate.drops.length, water: Math.round(plate.water()), error: gl.getError() };
  },
  // ms per frame (one step and one picture), GPU work waited for
  perf(frames = 120) {
    const px = new Uint8Array(4), sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    sync(); const t = performance.now();
    for (let i = 0; i < frames; i++) { plate.step(1 / 60); R.draw(plate, 1 / 60); sync(); }
    return { ms: +((performance.now() - t) / frames).toFixed(2), canvas: canvas.width + 'x' + canvas.height };
  },
};
if (hold) R.draw(plate, 0); else requestAnimationFrame(frame);
