// App shell: device, frame loop, camera, input and UI. The physics lives in solver.js, the look in renderer.js.
import { COLS, DEPTH, W, H, magX, magY } from './config.js';
import { createClock } from './clock.js';

const q = new URLSearchParams(location.search);
const num = (k, d) => { const v = parseFloat(q.get(k)); return Number.isFinite(v) ? v : d; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const $ = id => document.getElementById(id);
const canvas = $('view'), panel = $('panel');

const VOLUME = num('vol', 180);           // mm^3 of fluid per blob
const HOP = clamp(num('hop', 0.5), 0.15, 4);  // s per magnet-to-magnet step
const HAND_STRENGTH = 0.9;
const MAX_PIXELS = 3.6e6;
// quality ladder: device pixel ratio cap and renderer quality
const LEVELS = [[2, 2], [1.6, 2], [1.3, 2], [1, 1], [0.8, 1], [0.8, 0]];

const DEF = { yaw: num('yaw', 0), pitch: num('pitch', 0.06), zoom: clamp(num('zoom', 1), 0.8, 5) };
const camera = { ...DEF, fov: 26 * Math.PI / 180, dist: 0, target: [0, 0, 0] };
const goal = { ...DEF, x: 0, y: 0 };
const parallax = { x: 0, y: 0 };

let device, context, format, solver, renderer;
let xray = clamp(num('xray', 0), 0, 1), power = 1;
let hours12 = q.has('h') ? q.get('h') === '12' : localStorage.getItem('hours') === '12';
let mode = q.has('time') ? 'manual' : 'live', manualTime = null, shown = null;
const CLOCK_OV = JSON.parse(new URLSearchParams(location.search).get("c") || "{}"); // dev override of controller options
let clock = createClock({ volumePerBlob: VOLUME, hopTime: HOP, ...CLOCK_OV });
let ready = false, raf = 0, lastT = 0, simTime = 0, startAt = 0, fps = 0, frameMs = 16.7;
let volumes = null, volumesBusy = false, volumesAt = 0, healthAt = 0, inFlight = 0, lost = 0;
const scaled = new Float32Array(171);

// ---------------------------------------------------------------- time
const pad = n => String(n).padStart(2, '0');
function format24(h, m) {
  return hours12 ? `${String(h % 12 || 12).padStart(2, ' ')}:${pad(m)}` : `${pad(h)}:${pad(m)}`;
}
function parseTime(str) {
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(str ?? '');
  return m && +m[1] < 24 && +m[2] < 60 ? [+m[1], +m[2]] : null;
}
function currentTime() {
  if (mode === 'manual' && manualTime) return manualTime;
  const d = new Date();
  return [d.getHours(), d.getMinutes()];
}
function syncTime(opts) {
  const str = format24(...currentTime());
  if (str === shown && !opts) return;
  shown = str;
  clock.setTime(str, opts);
  canvas.setAttribute('aria-label', `Ferrofluid clock showing ${str.trim()}. Drag to orbit, scroll or pinch to zoom.`);
}
function setTime(str) {
  const t = parseTime(str);
  if (!t) return false;
  mode = 'manual'; manualTime = t; startAt = 0;
  $('time').value = `${pad(t[0])}:${pad(t[1])}`;
  $('live').setAttribute('aria-pressed', 'false');
  syncTime();
  return true;
}
function goLive() {
  mode = 'live'; startAt = 0;
  $('live').setAttribute('aria-pressed', 'true');
  syncTime();
}
function addMinute() {
  const [h, m] = currentTime(), t = (h * 60 + m + 1) % 1440;
  setTime(`${(t / 60) | 0}:${pad(t % 60)}`);
}
const shuffle = () => setTime(`${(Math.random() * 24) | 0}:${pad((Math.random() * 60) | 0)}`);
function toggleHours() {
  hours12 = !hours12;
  localStorage.setItem('hours', hours12 ? '12' : '24');
  labelHours();
  syncTime();
}
function labelHours() {
  $('hours').textContent = hours12 ? '12h' : '24h';
  $('hours').setAttribute('aria-label', `${hours12 ? 12 : 24} hour display`);
}
const targetBlobs = () => clock.targetCells().map(i => ({ x: magX(i % COLS), y: magY((i / COLS) | 0), volume: VOLUME }));

// ---------------------------------------------------------------- device
function fail(title, detail) {
  const box = $('message');
  box.hidden = false;
  box.replaceChildren(Object.assign(document.createElement('strong'), { textContent: title }), detail);
  cancelAnimationFrame(raf); raf = 0;
}

async function init() {
  ready = false;
  if (!navigator.gpu) {
    return fail('WebGPU is not available', 'This simulation runs on the graphics processor through WebGPU. Open it in a current Chrome, Edge or Safari, over https or localhost.');
  }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return fail('No graphics adapter found', 'The browser supports WebGPU but could not provide an adapter. Check that hardware acceleration is turned on.');
  const requiredFeatures = ['timestamp-query'].filter(f => adapter.features.has(f));
  device = await adapter.requestDevice({ requiredFeatures });
  device.lost.then(info => {
    if (info.reason === 'destroyed') return;
    cancelAnimationFrame(raf); raf = 0; ready = false;
    if (++lost > 3) return fail('The graphics device keeps resetting', 'Reload the page to try again.');
    console.warn('GPU device lost, restarting:', info.message);
    setTimeout(() => init().catch(crash), 500);
  });
  device.addEventListener?.('uncapturederror', e => console.error(e.error.message));
  format = navigator.gpu.getPreferredCanvasFormat();
  context = canvas.getContext('webgpu');
  context.configure({ device, format, alphaMode: 'opaque' });

  const [{ createSolver }, { createRenderer }] = await Promise.all([import('./solver.js'), import('./renderer.js')]);
  solver = await createSolver(device);
  renderer = await createRenderer(device, canvas, format);
  resize();

  // a fresh controller (also after device loss, so coils and fluid agree)
  clock = createClock({ volumePerBlob: VOLUME, hopTime: HOP, ...CLOCK_OV });
  volumes = null; volumesBusy = false; inFlight = 0; shown = null; simTime = 0;
  if (q.has('instant') || lost) {
    syncTime({ instant: true });
    solver.reset(targetBlobs());
    startAt = 0;
  } else {
    solver.reset(null);
    startAt = 0.6;               // let the pool settle, then raise the digits
  }
  hand.sent = null;
  lastT = 0;
  if (!document.hidden) raf = requestAnimationFrame(frame);
}
function crash(err) {
  console.error(err);
  fail('The simulation could not start', String(err?.message || err));
}

// ---------------------------------------------------------------- size and adaptive quality
let level = 0, slowFor = 0, fastFor = 0, patience = 8, raisedAt = -1e9;
function resize() {
  const cap = LEVELS[level][0], cw = canvas.clientWidth || innerWidth, ch = canvas.clientHeight || innerHeight;
  let s = Math.min(devicePixelRatio || 1, cap);
  s *= Math.min(1, Math.sqrt(MAX_PIXELS / (cw * ch * s * s)));
  const w = Math.max(1, Math.round(cw * s)), h = Math.max(1, Math.round(ch * s));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  renderer?.resize(w, h);
}
function adapt(dt) {
  if (simTime < 3) return;
  if (frameMs > 20.5) { slowFor += dt; fastFor = 0; } else if (frameMs < 17.6) { fastFor += dt; slowFor = 0; } else { slowFor = fastFor = 0; }
  if (slowFor > 1.5 && level < LEVELS.length - 1) {
    if (simTime - raisedAt < 6) patience = Math.min(patience * 2, 120);   // that upgrade was a mistake
    level++; slowFor = 0; resize();
  } else if (fastFor > patience && level > 0) {
    level--; fastFor = 0; raisedAt = simTime; resize();
  }
}

// ---------------------------------------------------------------- camera
const fit = () => renderer.fitDistance(camera.fov, canvas.width / canvas.height);
function updateCamera(dt) {
  const k = 1 - Math.exp(-dt * 12);
  const px = drag || q.has('instant') ? 0 : parallax.x, py = drag || q.has('instant') ? 0 : parallax.y;
  camera.yaw += (goal.yaw + px * 0.045 - camera.yaw) * k;
  camera.pitch += (goal.pitch + py * 0.03 - camera.pitch) * k;
  camera.zoom += (goal.zoom - camera.zoom) * k;
  camera.target[0] += (goal.x - camera.target[0]) * k;
  camera.target[1] += (goal.y - camera.target[1]) * k;
  camera.dist = fit() / camera.zoom;
}
const toPixels = (x, y) => {
  const r = canvas.getBoundingClientRect();
  return [(x - r.left) * canvas.width / r.width, (y - r.top) * canvas.height / r.height];
};
function zoomAt(factor, x, y) {
  const zoom = clamp(goal.zoom * factor, 0.8, 5), f = 1 - goal.zoom / zoom;
  const p = renderer?.pick(...toPixels(x, y), camera, DEPTH / 2);
  if (p && f > 0) { goal.x += (p.x - goal.x) * f; goal.y += (p.y - goal.y) * f; }
  goal.zoom = zoom;
  // the view centre may only wander as far as the zoom allows
  const room = Math.max(0, 1 - 1 / zoom);
  goal.x = clamp(goal.x, -W / 2 * room, W / 2 * room);
  goal.y = clamp(goal.y, -H / 2 * room, H / 2 * room);
}
const resetCamera = () => Object.assign(goal, DEF, { x: 0, y: 0 });

// ---------------------------------------------------------------- pointer
const pointers = new Map();
const hand = { mode: false, pointer: null, x: 0, y: 0, sent: null };
let drag = null, pinch = 0, lastTap = 0, moved = 0;

function updateHand() {
  let next = { x: 0, y: 0, strength: 0 };
  const p = hand.pointer !== null && pointers.get(hand.pointer);
  if (p) {
    const at = renderer.pick(...toPixels(p.x, p.y), camera, DEPTH);
    if (at) next = { x: at.x, y: at.y, strength: HAND_STRENGTH };
  }
  const key = next.strength ? `${next.x.toFixed(2)},${next.y.toFixed(2)}` : '';
  if (key !== hand.sent) { solver.setHand(next); hand.sent = key; }
  const puck = $('puck');
  puck.hidden = !p;
  if (p) { puck.style.left = `${p.x}px`; puck.style.top = `${p.y}px`; }
}

canvas.addEventListener('pointerdown', e => {
  if (e.button > 0) return;
  wake();
  try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  moved = 0;
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinch = Math.hypot(a.x - b.x, a.y - b.y);
    hand.pointer = null; drag = null;
  } else if (hand.mode || e.shiftKey) hand.pointer = e.pointerId;
  else drag = e.pointerId;
});
canvas.addEventListener('pointermove', e => {
  if (e.pointerType === 'mouse') {
    parallax.x = e.clientX / innerWidth * 2 - 1;
    parallax.y = e.clientY / innerHeight * 2 - 1;
  }
  const p = pointers.get(e.pointerId);
  if (!p) return;
  const dx = e.clientX - p.x, dy = e.clientY - p.y;
  p.x = e.clientX; p.y = e.clientY;
  moved += Math.abs(dx) + Math.abs(dy);
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinch > 0 && d > 0) zoomAt(d / pinch, (a.x + b.x) / 2, (a.y + b.y) / 2);
    pinch = d;
  } else if (drag === e.pointerId) {
    goal.yaw = clamp(goal.yaw - dx * 0.004, -0.8, 0.8);
    goal.pitch = clamp(goal.pitch + dy * 0.003, -0.35, 0.6);
  }
});
function release(e) {
  if (e.type === 'pointerup' && e.pointerType === 'touch' && pointers.size === 1 && moved < 8 && hand.pointer === null) {
    if (e.timeStamp - lastTap < 320) resetCamera();
    lastTap = e.timeStamp;
  }
  pointers.delete(e.pointerId);
  if (hand.pointer === e.pointerId) hand.pointer = null;
  if (drag === e.pointerId) drag = null;
  pinch = 0;
}
canvas.addEventListener('pointerup', release);
canvas.addEventListener('pointercancel', release);
canvas.addEventListener('dblclick', () => { if (!hand.mode) resetCamera(); });
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  const scale = e.deltaMode === 1 ? 30 : 1;
  zoomAt(Math.exp(-e.deltaY * scale * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX, e.clientY);
}, { passive: false });
document.addEventListener('pointerleave', () => { parallax.x = parallax.y = 0; });

// ---------------------------------------------------------------- UI
let idleTimer = 0;
function wake() {
  document.body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(function sleep() {
    if (panel.matches(':hover') || panel.querySelector(':focus-visible')) idleTimer = setTimeout(sleep, 1500);
    else document.body.classList.add('idle');
  }, 3500);
}
for (const type of ['pointermove', 'pointerdown', 'keydown', 'focusin']) addEventListener(type, wake, { passive: true });

function setXray(v) { xray = clamp(+v || 0, 0, 1); $('xray').value = xray; }
function setPower(v) {
  power = clamp(+v || 0, 0, 1.2);
  $('power').value = power;
  $('powerOut').textContent = `${Math.round(power * 100)}%`;
}
function setHandMode(on) {
  hand.mode = on;
  $('hand').setAttribute('aria-pressed', String(on));
  canvas.classList.toggle('magnet', on);
}
function fullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.()?.catch(() => {});
}
$('live').onclick = goLive;
$('plus').onclick = addMinute;
$('shuffle').onclick = shuffle;
$('time').onchange = e => setTime(e.target.value);
$('hours').onclick = toggleHours;
$('xray').oninput = e => setXray(e.target.value);
$('power').oninput = e => setPower(e.target.value);
$('hand').onclick = () => setHandMode(!hand.mode);
$('full').onclick = fullscreen;
if (!document.documentElement.requestFullscreen) $('full').hidden = true;

addEventListener('keydown', e => {
  if (e.key === 'Shift') canvas.classList.add('magnet');
  if (e.ctrlKey || e.metaKey || e.altKey || e.target.tagName === 'INPUT') return;
  const actions = {
    l: goLive, '+': addMinute, '=': addMinute, s: shuffle, f: fullscreen, r: resetCamera, '0': resetCamera,
    x: () => setXray(xray > 0.5 ? 0 : 1), m: () => setHandMode(!hand.mode), h: () => { panel.hidden = !panel.hidden; },
    t: () => { $('time').focus(); try { $('time').showPicker?.(); } catch { /* needs a gesture */ } },
    ArrowUp: () => setPower(power + 0.05), ArrowDown: () => setPower(power - 0.05),
  };
  const act = actions[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (act) { e.preventDefault(); act(); }
});
addEventListener('keyup', e => { if (e.key === 'Shift') canvas.classList.toggle('magnet', hand.mode); });
addEventListener('blur', () => { hand.pointer = null; drag = null; pointers.clear(); canvas.classList.toggle('magnet', hand.mode); });

// ---------------------------------------------------------------- loop
function readBack(now) {
  if (!volumesBusy && now - volumesAt > 250) {
    volumesBusy = true; volumesAt = now;
    const s = solver;
    s.readVolumes().then(v => { if (s === solver) volumes = v; }).catch(() => {}).finally(() => { if (s === solver) volumesBusy = false; });
  }
  if (now - healthAt > 3000) {
    healthAt = now;
    const s = solver;
    s.stats?.().then(st => {
      if (st.nan && s === solver) { console.warn('solver produced NaN, resetting'); s.reset(targetBlobs()); }
    }).catch(() => {});
  }
}

// A slow frame that then simulates more time makes the next frame slower still, and the loop locks at about 45 fps.
// So a late frame advances one 60 Hz step at most; only a GPU that stays too slow for that gets longer steps.
let lateFor = 0, longUntil = 0;
function stepFor(real) {
  if (simTime < longUntil) return Math.min(real, 1 / 30);
  const dt = Math.min(real, 1 / 58);
  lateFor = Math.max(0, lateFor + (real > 1 / 50 ? dt : -dt));
  if (lateFor > 6) { lateFor = 0; longUntil = simTime + 30; }
  return dt;
}

function frame(now) {
  raf = requestAnimationFrame(frame);
  if (inFlight >= 2) return;                       // never let the GPU queue build up
  const real = lastT ? (now - lastT) / 1000 : 1 / 60;
  lastT = now;
  if (real < 0.25) {
    frameMs += (real * 1000 - frameMs) * 0.05;
    fps = 1000 / frameMs;
  }
  const dt = stepFor(real);
  simTime += dt;

  if (simTime >= startAt) syncTime();
  // closed loop only while the coils can actually hold what they are asked to
  const trusted = power > 0.8 && hand.pointer === null ? volumes : null;
  const currents = clock.update(dt, trusted);
  for (let i = 0; i < scaled.length; i++) scaled[i] = Math.min(1.3, currents[i] * power);

  updateCamera(dt);
  updateHand();
  solver.setCurrents(scaled);
  const encoder = device.createCommandEncoder();
  solver.step(encoder, dt);
  renderer.render(encoder, context.getCurrentTexture().createView(), {
    stateTexture: solver.stateTexture, currents: scaled, camera, xray, time: simTime, quality: LEVELS[level][1],
  });
  device.queue.submit([encoder.finish()]);
  inFlight++;
  const d = device;
  d.queue.onSubmittedWorkDone().then(() => { if (d === device) { inFlight--; ready = true; } });

  readBack(now);
  adapt(dt);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { cancelAnimationFrame(raf); raf = 0; } else if (!raf && solver && $('message').hidden) {
    lastT = 0; volumes = null;
    raf = requestAnimationFrame(frame);
  }
});
new ResizeObserver(() => resize()).observe(canvas);
addEventListener('resize', resize);                // also catches a change of pixel ratio
setInterval(() => { if (!document.hidden && fps) $('fps').textContent = `${fps.toFixed(0)} fps`; }, 500);

window.app = {
  get solver() { return solver; }, get renderer() { return renderer; }, get clock() { return clock; }, get device() { return device; },
  get ready() { return ready; }, get xray() { return xray; }, set xray(v) { setXray(v); },
  get power() { return power; }, set power(v) { setPower(v); },
  get quality() { return { level, dprCap: LEVELS[level][0], quality: LEVELS[level][1] }; },
  setTime, goLive, camera, goal, fps: () => fps,
};

labelHours();
setXray(xray);
if (q.has('time')) {
  manualTime = parseTime(q.get('time'));
  if (manualTime) { $('live').setAttribute('aria-pressed', 'false'); $('time').value = manualTime.map(pad).join(':'); } else mode = 'live';
}
if (q.get('ui') === '0') panel.hidden = true;
wake();
init().catch(crash);
