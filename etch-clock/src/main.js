import { VERSION, COLOURS } from './config.js';
import { createClock } from './clock.js';
import { createSheet } from './sheet.js';
import { createLight } from './light.js';
import { createRenderer } from './renderer.js';
import { createCamera } from './camera.js';

const $ = id => document.getElementById(id), KEY = 'etch';
const settings = { colour: 'peacock', keep: false, h24: true };
try { const s = JSON.parse(localStorage.getItem(KEY)); if (s?.version === VERSION) for (const k in settings) if (typeof s[k] === typeof settings[k]) settings[k] = s[k]; } catch {}
if (!COLOURS[settings.colour]) settings.colour = 'peacock';
const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ version: VERSION, ...settings })); } catch {} };
const fail = text => { $('error').textContent = text; $('error').hidden = false; };

async function start() {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return fail('This page needs WebGPU. A current Chrome, Edge or Safari has it.');
  const device = await adapter.requestDevice(); const canvas = $('view'), context = canvas.getContext('webgpu'), format = navigator.gpu.getPreferredCanvasFormat();
  device.lost.then(i => { if (i.reason !== 'destroyed') fail('The graphics device was lost. Reload the page.'); });
  device.addEventListener('uncapturederror', e => console.error(e.error.message));
  context.configure({ device, format, alphaMode: 'opaque' });

  let fake = null;                                                   // tests can set the time of day
  const clock = createClock(settings, () => fake ?? new Date());
  const sheet = createSheet(device), light = createLight(device, sheet.height), camera = createCamera(canvas);
  const renderer = createRenderer(device, context, format, sheet.height, light);
  const albedo = [...COLOURS[settings.colour]];
  let dirty = true, settle = 1, last = 0, manual = false;

  /** Advance everything by dt and draw if anything changed. */
  function tick(dt) {
    const w = Math.max(1, Math.round(canvas.clientWidth * Math.min(devicePixelRatio, 2))), h = Math.max(1, Math.round(canvas.clientHeight * Math.min(devicePixelRatio, 2)));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; dirty = true; }
    if (clock.advance(dt)) settle = 0.6; else settle = Math.max(0, settle - dt);
    let tint = false; const goal = COLOURS[settings.colour];
    for (let i = 0; i < 3; i++) { const d = goal[i] - albedo[i]; if (Math.abs(d) > 1e-4) { albedo[i] += d * (1 - Math.exp(-dt * 7)); tint = true; } else albedo[i] = goal[i]; }
    const moving = camera.advance(dt);
    if (!(settle > 0 || tint || moving || dirty)) return false;
    const enc = device.createCommandEncoder();
    if (settle > 0) sheet.encode(enc, dt, clock.pressure);
    if (settle > 0 || tint || dirty) light.encode(enc, albedo);
    renderer.encode(enc, camera, albedo); device.queue.submit([enc.finish()]); dirty = false;
    return true;
  }
  const frame = t => { if (!manual) { tick(Math.min(Math.max((t - last) / 1000, 0), 1 / 24)); last = t; } requestAnimationFrame(frame); };
  requestAnimationFrame(t => { last = t; frame(t); });
  new ResizeObserver(() => { dirty = true; }).observe(canvas);

  // controls
  const sync = () => {
    for (const b of document.querySelectorAll('[data-colour]')) b.setAttribute('aria-checked', String(b.dataset.colour === settings.colour));
    $('keep').checked = settings.keep; $('h24').checked = settings.h24;
  };
  document.querySelectorAll('[data-colour]').forEach(b => b.addEventListener('click', () => { settings.colour = b.dataset.colour; save(); sync(); }));
  $('keep').addEventListener('change', e => { settings.keep = e.target.checked; save(); });
  $('h24').addEventListener('change', e => { settings.h24 = e.target.checked; save(); clock.refresh(); });
  $('show').addEventListener('click', () => clock.showNow()); sync();
  let idle; const wake = () => { document.body.classList.remove('idle'); clearTimeout(idle); idle = setTimeout(() => document.body.classList.add('idle'), 4000); };
  for (const e of ['pointermove', 'pointerdown', 'keydown', 'focusin']) addEventListener(e, wake); wake();

  window.app = {
    device, sheet, clock, camera, settings, tick,
    manual(on) { manual = on; }, time(s) { fake = s ? new Date(s) : null; }, redraw() { dirty = true; },
    async run(seconds, dt = 1 / 60) { let n = 0; for (let t = 0; t < seconds - 1e-9; t += dt) { tick(dt); if (++n % 20 === 0) await device.queue.onSubmittedWorkDone(); } },
  };
}
start().catch(e => { console.error(e); fail('Could not start: ' + e.message); });
