// App shell: device, frame loop, camera, input and UI. The physics lives in solver.js, the look in renderer.js.
import { COLS, NMAG, DEPTH, DEPTH_SPEC, GRID, DEFAULT_GRID, SCALE, BLOB_SCALE, TANK_KEY, W, H, PARAMS, POLE_Z, magX, magY } from './config.js';
import { CLOCKABLE } from './layout.js';
import { createClock } from './clock.js';
import { createFreeform, magnetAt } from './freeform.js';
import { createSettings } from './settings.js';
import { STYLES } from './styles.js';

const q = new URLSearchParams(location.search);
const num = (k, d) => { const v = parseFloat(q.get(k)); return Number.isFinite(v) ? v : d; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const $ = id => document.getElementById(id);
const canvas = $('view'), panel = $('panel');

let VOLUME, HOP;                          // mm^3 of fluid per magnet, s per magnet-to-magnet step (the style's, see settings)
const URL_CLOCK = {};
if (Number.isFinite(num('vol', NaN))) URL_CLOCK.volumePerBlob = num('vol');
if (Number.isFinite(num('hop', NaN))) URL_CLOCK.hopTime = clamp(num('hop'), 0.15, 4);
const FALL = 1.5, REFILL_WAIT = 0.6;      // s of simulated time with the coils off before the clock starts over
const HAND_STRENGTH = 0.9;
const MAX_PIXELS = 3.6e6;
// quality ladder: device pixel ratio cap and renderer quality
const LEVELS = [[2, 2], [1.6, 2], [1.3, 2], [1, 1], [0.8, 1], [0.8, 0]];

const DEF = { yaw: num('yaw', 0), pitch: num('pitch', 0.06), zoom: clamp(num('zoom', 1), 0.8, 5) };
const camera = { ...DEF, fov: 26 * Math.PI / 180, dist: 0, target: [0, 0, 0] };
const goal = { ...DEF, x: 0, y: 0 };
let panned = false;          // moved by hand: the view centre may then be anywhere on the panel, at any zoom

let device, context, format, solver, renderer;
let xray = clamp(num('xray', 0), 0, 1), power = 1;
let hours12 = q.has('h') ? q.get('h') === '12' : localStorage.getItem('hours') === '12';
let timeMode = q.has('time') ? 'manual' : 'live', manualTime = null, shown = null;
const CLOCK_OV = JSON.parse(new URLSearchParams(location.search).get("c") || "{}"); // dev override of controller options
// The settings are those of the 14 mm magnet: fluid per magnet goes with its size, travel time with the pitch (same mm/s),
// a slug's fluid with the length of stroke it fills (in cells).
const PER_GRID = { volumePerBlob: BLOB_SCALE, hopTime: SCALE };
/** a setting as the controller's option(s) */
function clockOption(key, v) {
  if (key === 'maxClaim') return { maxClaim: Math.round(v / SCALE) };
  if (key === 'fallFrom') return { fallFrom: v, fallBy: +(v + 0.4).toFixed(2) };     // the release takes 0.4 of a step
  return { [key]: v * (PER_GRID[key] ?? 1) };
}
const newClock = () => createClock({ mode: STYLES[settings.style].clock.mode,
  ...Object.assign({}, ...Object.entries(settings.clockOptions).map(([k, v]) => clockOption(k, v))), ...CLOCK_OV });
let clock;
let view = 'clock';          // 'clock' | 'freeform'
let resume = null;           // {t, coils}: all coils off, a fresh clock in t seconds (coils: what freeform had lit)
let xrayBefore = null;       // X-ray to go back to when freeform raised it
let ready = false, raf = 0, lastT = 0, simTime = 0, startAt = 0, fps = 0, frameMs = 16.7;
let volumes = null, volumesBusy = false, volumesAt = 0, healthAt = 0, inFlight = 0, lost = 0;
const scaled = new Float32Array(NMAG);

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
  if (timeMode === 'manual' && manualTime) return manualTime;
  const d = new Date();
  return [d.getHours(), d.getMinutes()];
}
function syncTime(opts) {
  if (view !== 'clock' || resume) return;       // no clock running
  const str = format24(...currentTime());
  if (str === shown && !opts) return;
  shown = str;
  clock.setTime(str, opts);
  label();
}
function label() {
  const on = freeform.coils.reduce((n, v) => n + (v > 0), 0);
  canvas.setAttribute('aria-label', view === 'freeform'
    ? `Ferrofluid tank, freeform mode, ${on} magnets on. Click or drag across magnets to switch them; right-drag to orbit, middle-drag to pan, scroll or pinch to zoom.`
    : `Ferrofluid clock${shown ? ` showing ${shown.trim()}` : ''}. Drag to orbit, middle-drag to pan, scroll or pinch to zoom.`);
}
function setTime(str) {
  const t = parseTime(str);
  if (!t) return false;
  timeMode = 'manual'; manualTime = t; startAt = 0;
  $('time').value = `${pad(t[0])}:${pad(t[1])}`;
  $('live').setAttribute('aria-pressed', 'false');
  syncTime();
  return true;
}
function goLive() {
  timeMode = 'live'; startAt = 0;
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
// what the tank is refilled with after trouble: the digits in place, or just the pool
const targetBlobs = () => view !== 'clock' || resume ? null
  : clock.targetCells().map(i => ({ x: magX(i % COLS), y: magY((i / COLS) | 0), volume: VOLUME * PER_GRID.volumePerBlob }));

// ---------------------------------------------------------------- modes
function hint() {
  const coarse = matchMedia('(pointer: coarse)').matches;
  const h = $('hint');
  h.textContent = !CLOCKABLE ? 'This grid is too narrow for digits (17 columns): freeform only. Click or drag across magnets.'
    : view === 'freeform'
    ? `Click or drag across magnets to switch them. ${coarse ? 'Drag outside them to orbit.' : 'Right-drag to orbit, middle-drag to pan.'}`
    : coarse ? 'Drag to orbit, pinch to zoom.' : 'Drag to orbit, middle-drag to pan, scroll to zoom.';
  h.classList.remove('show'); void h.offsetWidth; h.classList.add('show');
}
function setMode(m) {
  if ((m !== 'clock' && m !== 'freeform') || m === view || (m === 'clock' && !CLOCKABLE)) return;
  freeform.end(); drag = null; hand.pointer = null;
  view = m;
  if (m === 'freeform') {
    if (resume) freeform.coils.set(resume.coils ?? new Float32Array(NMAG));     // flipped straight back
    else if (clock) {
      // the magnets that hold the digits stay on
      freeform.currents.set(clock.currents);
      clock.currents.forEach((v, i) => { freeform.coils[i] = v > 0.5 ? 1 : 0; });
    }
    resume = null;
    xrayBefore = xray < 0.6 ? xray : null;
    if (xray < 0.6) setXray(0.6);
  } else {
    resume = { t: FALL, coils: freeform.coils.slice() };
    freeform.coils.fill(0);
    shown = null;
    if (xrayBefore !== null) setXray(xrayBefore);
    xrayBefore = null;
  }
  document.body.dataset.mode = m;
  $('modeClock').setAttribute('aria-pressed', String(m === 'clock'));
  $('modeFree').setAttribute('aria-pressed', String(m === 'freeform'));
  settings.setFreeform(m === 'freeform');
  label(); hint();
}
function refill() {
  if (!solver) return;
  solver.reset(null);
  volumes = null;
  if (view === 'clock') {
    if (!resume) freeform.currents.set(clock.currents);
    freeform.coils.fill(0);
    resume = { t: REFILL_WAIT, coils: null };
    shown = null;
  }
}

// A new tank build is read at load: store it, note where we are, and start the page again.
const RESUME_KEY = 'ferrofluid.resume';
let wasMode = 'clock';
function rebuild(change) {
  const tank = { depth: DEPTH, grid: GRID, ...change }, url = new URL(location.href);
  url.searchParams.delete('depth'); url.searchParams.delete('grid');
  try {
    if (tank.depth === DEPTH_SPEC.def && tank.grid === DEFAULT_GRID) localStorage.removeItem(TANK_KEY);
    else localStorage.setItem(TANK_KEY, JSON.stringify(tank));
    // (a grid without digits forces freeform: remember which mode it was forced from)
    sessionStorage.setItem(RESUME_KEY, JSON.stringify({ mode: CLOCKABLE ? view : wasMode, timeMode, manualTime, xray: xrayBefore ?? xray, power, brush: freeform.brush,
      settings: settings.open, grid: GRID, coils: view === 'freeform' ? [...freeform.coils] : null }));
  } catch {
    url.searchParams.set('depth', tank.depth); url.searchParams.set('grid', tank.grid);      // no storage: carry it in the address
  }
  location.replace(url);
}
function restore() {
  let s = null;
  try { s = JSON.parse(sessionStorage.getItem(RESUME_KEY)); sessionStorage.removeItem(RESUME_KEY); } catch { /* nothing to restore */ }
  if (!s || typeof s !== 'object') return;
  if (s.timeMode === 'manual' && Array.isArray(s.manualTime)) setTime(s.manualTime.join(':').replace(/:(\d)$/, ':0$1'));
  else if (s.timeMode === 'live') goLive();
  setXray(s.xray); setPower(s.power ?? 1); setBrush(s.brush ?? 1);
  if (s.mode === 'freeform') wasMode = 'freeform';
  setMode(s.mode);
  if (view === 'freeform' && s.grid === GRID && s.coils?.length === NMAG) freeform.coils.set(s.coils);
  if (s.settings) settings.toggle(true);
}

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
  clock = newClock();
  volumes = null; volumesBusy = false; inFlight = 0; shown = null; simTime = 0; resume = null;
  if (view === 'freeform') {
    solver.reset(null);          // the lit coils are kept
    startAt = 0;
  } else if (q.has('instant') || lost) {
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

// ---------------------------------------------------------------- field view
const FIELD_KEY = 'ferrofluid.field';
const fieldView = (() => {
  let s = null;
  try { s = JSON.parse(localStorage.getItem(FIELD_KEY)); } catch { /* bad or unavailable */ }
  const on = q.has('field') ? q.get('field') !== '0' : s?.on === true;
  return { on, intensity: typeof s?.intensity === 'number' && s.intensity >= 0.2 && s.intensity <= 1.2 ? s.intensity : 0.8 };
})();
function setField(change) {
  Object.assign(fieldView, change);
  $('field').setAttribute('aria-pressed', String(fieldView.on));
  $('legend').hidden = !fieldView.on;
  try { localStorage.setItem(FIELD_KEY, JSON.stringify(fieldView)); } catch { /* not kept */ }
}
/** what the renderer draws, from the parameters of this frame */
const fieldOptions = () => fieldView.on ? { intensity: fieldView.intensity, muR: PARAMS.muR, Ms: PARAMS.Ms, sigma: PARAMS.sigma,
  drhog: (PARAMS.rho - PARAMS.rhoCarrier) * PARAMS.g } : null;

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
  camera.yaw += (goal.yaw - camera.yaw) * k;
  camera.pitch += (goal.pitch - camera.pitch) * k;
  camera.zoom += (goal.zoom - camera.zoom) * k;
  const kp = pan ? 1 : k;                    // a pan follows the pointer at once
  camera.target[0] += (goal.x - camera.target[0]) * kp;
  camera.target[1] += (goal.y - camera.target[1]) * kp;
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
  limitView();
}
// zooming alone lets the view centre wander only as far as the zoom allows; a pan may take it anywhere on the panel
function limitView() {
  const room = panned ? 1 : Math.max(0, 1 - 1 / goal.zoom);
  goal.x = clamp(goal.x, -W / 2 * room, W / 2 * room);
  goal.y = clamp(goal.y, -H / 2 * room, H / 2 * room);
}
const resetCamera = () => { panned = false; Object.assign(goal, DEF, { x: 0, y: 0 }); };

// Panning (middle button): the point of the back panel that was taken hold of stays under the pointer. Worked out on the
// view as it is heading (goal), so that easing still under way does not come into it.
const panelPoint = (x, y) => renderer?.pick(...toPixels(x, y),
  { ...camera, yaw: goal.yaw, pitch: goal.pitch, dist: fit() / goal.zoom, target: [goal.x, goal.y, 0] }, 0);
function panTo(x, y) {
  const at = panelPoint(x, y);
  if (!at || !pan.at) return;
  panned = true;
  goal.x += pan.at.x - at.x; goal.y += pan.at.y - at.y;
  limitView();
}

// ---------------------------------------------------------------- pointer
const pointers = new Map();
const hand = { mode: false, pointer: null, x: 0, y: 0, sent: null };
let drag = null, pan = null, pinch = 0, lastTap = 0, moved = 0, hover = null;   // pan: {pointer, at: the point held}

const magnetUnder = (x, y) => {
  const p = renderer?.pick(...toPixels(x, y), camera, POLE_Z);   // the pole faces, as seen through X-ray
  return p ? magnetAt(p.x, p.y) : -1;
};
const freeform = createFreeform({ hit: magnetUnder, ring: $('ring'), onChange: () => label() });
function projectCss(x, y, z) {
  const p = renderer.project(x, y, z, camera);
  if (!p) return null;
  const r = canvas.getBoundingClientRect();
  return [r.left + p.x * r.width / canvas.width, r.top + p.y * r.height / canvas.height];
}
function updateRing() {
  const show = view === 'freeform' && hover && drag === null && !pan && hand.pointer === null && !hand.mode && pointers.size < 2
    && !document.body.classList.contains('idle');
  freeform.showRing(show ? magnetUnder(hover.x, hover.y) : -1, projectCss);
}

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
  const free = view === 'freeform';
  if (e.button > 0 && e.button !== 1 && !(free && e.button === 2)) return;
  if (e.button === 1) e.preventDefault();
  wake();
  try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  moved = 0;
  hover = e.pointerType === 'touch' ? null : { x: e.clientX, y: e.clientY };
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinch = Math.hypot(a.x - b.x, a.y - b.y);
    hand.pointer = null; drag = null; pan = null;
    freeform.revert();               // it was a pinch all along
  } else if (pointers.size > 2) return;
  else if (e.button === 1) { camera.target[0] = goal.x; camera.target[1] = goal.y; pan = { pointer: e.pointerId, at: panelPoint(e.clientX, e.clientY) }; }
  else if (e.button === 0 && (hand.mode || e.shiftKey)) hand.pointer = e.pointerId;
  else if (!free || e.button === 2 || e.altKey || e.ctrlKey || !freeform.begin(e)) drag = e.pointerId;
});
canvas.addEventListener('pointermove', e => {
  // (a release that never arrived, e.g. swallowed by a menu: nothing moves with no button held)
  if (e.pointerType === 'mouse' && e.buttons === 0 && pointers.has(e.pointerId)) release(e);
  if (e.pointerType !== 'touch') hover = { x: e.clientX, y: e.clientY };
  const p = pointers.get(e.pointerId);
  if (!p) return;
  const dx = e.clientX - p.x, dy = e.clientY - p.y;
  p.x = e.clientX; p.y = e.clientY;
  moved += Math.abs(dx) + Math.abs(dy);
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinch > 0 && d > 0) zoomAt(d / pinch, (a.x + b.x) / 2, (a.y + b.y) / 2);
    pinch = d;
  } else if (pan?.pointer === e.pointerId) panTo(e.clientX, e.clientY);
  else if (freeform.move(e)) return;
  else if (drag === e.pointerId) {
    goal.yaw = clamp(goal.yaw - dx * 0.004, -0.8, 0.8);
    goal.pitch = clamp(goal.pitch + dy * 0.003, -0.35, 0.6);
  }
});
function release(e) {
  freeform.end(e);
  if (view === 'clock' && e.type === 'pointerup' && e.pointerType === 'touch' && pointers.size === 1 && moved < 8 && hand.pointer === null) {
    if (e.timeStamp - lastTap < 320) resetCamera();
    lastTap = e.timeStamp;
  }
  pointers.delete(e.pointerId);
  if (hand.pointer === e.pointerId) hand.pointer = null;
  if (drag === e.pointerId) drag = null;
  if (pan?.pointer === e.pointerId) pan = null;
  pinch = 0;
}
// (no autoscroll, and no paste on the systems that paste with the middle button)
for (const type of ['mousedown', 'auxclick']) canvas.addEventListener(type, e => { if (e.button === 1) e.preventDefault(); });
canvas.addEventListener('pointerup', release);
canvas.addEventListener('pointercancel', release);
canvas.addEventListener('dblclick', () => { if (!hand.mode && view === 'clock') resetCamera(); });
canvas.addEventListener('contextmenu', e => { if (view === 'freeform') e.preventDefault(); });
canvas.addEventListener('pointerleave', () => { hover = null; });
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  const scale = e.deltaMode === 1 ? 30 : 1;
  zoomAt(Math.exp(-e.deltaY * scale * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX, e.clientY);
}, { passive: false });

// ---------------------------------------------------------------- UI
let idleTimer = 0;
function wake() {
  document.body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(function sleep() {
    if (settings.open || panel.matches(':hover') || panel.querySelector(':focus-visible')) idleTimer = setTimeout(sleep, 1500);
    else document.body.classList.add('idle');
  }, 3500);
}
for (const type of ['pointermove', 'pointerdown', 'keydown', 'focusin']) addEventListener(type, wake, { passive: true });

function setClockOption(key, v) {
  if (key === 'volumePerBlob') VOLUME = v; else if (key === 'hopTime') HOP = v;
  // the running controller reads its options as it goes; a plan already under way keeps its hop time
  if (clock) Object.assign(clock.options, clockOption(key, v));
}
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
function setBrush(v) {
  freeform.brush = clamp(+v || 1, 0.2, 1.3);
  $('brush').value = freeform.brush;
  $('brushOut').textContent = freeform.brush.toFixed(2);
}
const userXray = v => { xrayBefore = null; setXray(v); };
$('modeClock').onclick = () => setMode('clock');
$('modeFree').onclick = () => setMode('freeform');
$('allOff').onclick = () => freeform.clear();
$('brush').oninput = e => setBrush(e.target.value);
$('live').onclick = goLive;
$('plus').onclick = addMinute;
$('shuffle').onclick = shuffle;
$('time').onchange = e => setTime(e.target.value);
$('hours').onclick = toggleHours;
$('xray').oninput = e => userXray(e.target.value);
$('power').oninput = e => setPower(e.target.value);
$('hand').onclick = () => setHandMode(!hand.mode);
$('full').onclick = fullscreen;
$('field').onclick = () => setField({ on: !fieldView.on });
if (!document.documentElement.requestFullscreen) $('full').hidden = true;

addEventListener('keydown', e => {
  if (e.key === 'Shift') canvas.classList.add('magnet');
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Escape' && settings.open) { e.preventDefault(); settings.toggle(false); return; }
  // sliders keep their own keys, but must not swallow the panel's
  if (e.target.tagName === 'INPUT' && !(e.target.type === 'range' && e.key.toLowerCase() === 'p')) return;
  if (e.target.tagName === 'SELECT' && e.key.toLowerCase() !== 'p') return;     // letters pick options there
  const clockKeys = view !== 'clock' ? {} : {
    l: goLive, '+': addMinute, '=': addMinute, s: shuffle,
    t: () => { $('time').focus(); try { $('time').showPicker?.(); } catch { /* needs a gesture */ } },
  };
  const actions = {
    ...clockKeys, f: fullscreen, r: resetCamera, '0': resetCamera,
    c: () => setMode(view === 'clock' ? 'freeform' : 'clock'), p: () => settings.toggle(),
    x: () => userXray(xray > 0.5 ? 0 : 1), g: () => setField({ on: !fieldView.on }), m: () => setHandMode(!hand.mode), h: () => { panel.hidden = !panel.hidden; },
    ArrowUp: () => setPower(power + 0.05), ArrowDown: () => setPower(power - 0.05),
  };
  const act = actions[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (act) { e.preventDefault(); act(); }
});
addEventListener('keyup', e => { if (e.key === 'Shift') canvas.classList.toggle('magnet', hand.mode); });
addEventListener('blur', () => { freeform.end(); hover = null; hand.pointer = null; drag = null; pan = null; pointers.clear(); canvas.classList.toggle('magnet', hand.mode); });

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

  const fluidDt = dt * PARAMS.timeScale;           // coil timing follows the fluid's clock
  let currents;
  if (view === 'freeform' || resume) {
    currents = freeform.update(fluidDt);
    if (resume && (resume.t -= fluidDt) <= 0) {
      resume = null; clock = newClock(); volumes = null; shown = null; startAt = 0;
      syncTime();
    }
  } else {
    if (simTime >= startAt) syncTime();
    // closed loop only while the coils can actually hold what they are asked to
    const trusted = power > 0.8 && hand.pointer === null ? volumes : null;
    currents = clock.update(fluidDt, trusted);
  }
  for (let i = 0; i < scaled.length; i++) scaled[i] = Math.min(1.3, currents[i] * power);

  updateCamera(dt);
  updateHand();
  updateRing();
  solver.setCurrents(scaled);
  const encoder = device.createCommandEncoder();
  solver.step(encoder, dt);
  renderer.render(encoder, context.getCurrentTexture().createView(), {
    stateTexture: solver.stateTexture, fieldBuffer: solver.field.buffer, fieldVersion: solver.field.version, currents: scaled, camera, xray, time: simTime, quality: LEVELS[level][1],
    field: fieldOptions(),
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
  setTime, goLive, camera, goal, fps: () => fps, setMode, get settings() { return settings; },
  get mode() { return view; }, get field() { return fieldView; }, get coils() { return freeform.coils; }, get freeform() { return freeform; },
};

// another style is another way of moving the fluid: start again from the pool
function setStyle() {
  ({ volumePerBlob: VOLUME, hopTime: HOP } = settings.options);
  if (view === 'clock') refill(); else if (resume) resume.coils = null;
  clock = newClock();
}
const settings = createSettings({
  root: $('settings'), button: $('settingsBtn'), style: q.get('style'), overrides: URL_CLOCK,
  onClock: setClockOption, onStyle: setStyle, onRefill: refill, onTank: rebuild, onToggle: wake, intensity: fieldView.intensity, onIntensity: v => setField({ intensity: v }),
});
({ volumePerBlob: VOLUME, hopTime: HOP } = settings.options);
clock = newClock();
// the settings panel ends above the toolbar, whatever height that wraps to
new ResizeObserver(() => {
  const bar = panel.offsetHeight ? innerHeight - panel.getBoundingClientRect().top : 0;
  document.documentElement.style.setProperty('--bar', `${Math.round(bar)}px`);
}).observe(panel);

labelHours();
setField({});
setXray(xray);
setBrush(1);
document.body.dataset.mode = view;
if (q.has('time')) {
  manualTime = parseTime(q.get('time'));
  if (manualTime) { $('live').setAttribute('aria-pressed', 'false'); $('time').value = manualTime.map(pad).join(':'); } else timeMode = 'live';
}
if (q.get('ui') === '0') panel.hidden = true;
if (q.get('mode') === 'freeform') setMode('freeform');
if (!CLOCKABLE) {
  $('modeClock').disabled = true;
  $('modeClock').title = 'This magnet grid is too narrow for digits (they need 17 columns)';
  setMode('freeform');              // (before restoring: there is no clock to give a time to)
}
restore();
wake();
init().catch(crash);
