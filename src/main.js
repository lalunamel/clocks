// The page: time source, frame loop that sleeps when nothing turns, and the small control bar.
import { Clockwork, localTime } from './clockwork.js';
import { createRenderer } from './render.js';
import { load, save, CHOICES } from './settings.js';

const query = new URLSearchParams(location.search);
const canvas = document.querySelector('canvas');
const renderer = createRenderer(canvas);
const settings = load(localStorage);
for (const k in CHOICES) {       // ?mode=…&format=…&edition=… for this visit only
  const v = k === 'format' ? Number(query.get(k)) : query.get(k);
  if (CHOICES[k].includes(v)) settings[k] = v;
}

// Time runs on the steady clock and is held to the wall clock; ?time=HH:MM[:SS] starts from another moment.
let shift = 0;
if (query.has('time')) {
  const [h, m, s = 0] = query.get('time').split(':').map(Number), d = new Date();
  d.setHours(h, m, s, 0);
  shift = d.getTime() / 1000 - Date.now() / 1000;
}
const wall = () => Date.now() / 1000 + shift;
let offset = wall() - performance.now() / 1000;
const now = () => performance.now() / 1000 + offset;

const work = new Clockwork(now(), { ...settings, clock: localTime });
// a hand's angle is kept unwrapped and never jumps
let shown = work.state(now()).map(s => s.a);    // angles on screen
let dirty = true, frame = 0, timer = 0, due = Infinity;
let drawn = 0, ticked = now();

function paint(angles) {
  renderer.draw(angles, settings.edition);
  shown = angles; dirty = false; drawn++;
}

function tick() {
  frame = 0; clearTimeout(timer); due = Infinity;
  if (document.hidden) return;
  let t = now();
  // the wall clock was set, or the machine slept: carry on from the angles on screen
  const jumped = Math.abs(wall() - t) > 1;
  if (jumped) { offset += wall() - t; t = now(); }
  if (jumped || t - ticked > 2.5) work.resume(t, shown);
  ticked = t;
  work.update(t);
  const angles = work.tracks.map(k => k.at(t).a);
  if (dirty || angles.some((a, i) => a !== shown[i])) paint(angles);
  if (work.moving(t, 0.1)) { due = t; frame = requestAnimationFrame(tick); return; }
  const wake = Math.min(work.start > t ? work.start : work.end, t + 1);
  due = Math.max(wake, t + 0.02);
  timer = setTimeout(tick, (due - t) * 1000 - 8);
}

// after a pause in ticking (hidden tab, sleep) the motors stay where they were last seen
let hiddenSince = 0;
function kick() { if (!frame) tick(); }
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenSince = now(); cancelAnimationFrame(frame); frame = 0; clearTimeout(timer); return; }
  offset = wall() - performance.now() / 1000;
  if (hiddenSince) work.resume(now(), shown);
  hiddenSince = 0; ticked = now(); dirty = true; kick();
});

function resize() {
  const dpr = Math.min(devicePixelRatio || 1, 3);
  const W = Math.round(canvas.clientWidth * dpr), H = Math.round(canvas.clientHeight * dpr);
  if (W !== canvas.width || H !== canvas.height) { canvas.width = W; canvas.height = H; }
  dirty = true; paint(shown);     // setting the size clears the canvas: draw in the same task
}
new ResizeObserver(resize).observe(canvas);
matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener?.('change', resize);
canvas.addEventListener('webglcontextrestored', () => { renderer.rebuild(); dirty = true; kick(); });

// ---- controls
const bar = document.querySelector('nav');
let hideTimer = 0;
function reveal() {
  bar.classList.add('on'); document.body.classList.remove('idle');
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    if (bar.matches(':hover') || bar.querySelector(':focus-visible')) return reveal();
    bar.classList.remove('on'); document.body.classList.add('idle');
  }, 2600);
}
for (const e of ['pointermove', 'pointerdown', 'keydown', 'focusin']) addEventListener(e, reveal);

function sync() {
  for (const b of bar.querySelectorAll('[data-k]'))
    b.setAttribute('aria-pressed', String(String(settings[b.dataset.k]) === b.dataset.v));
  document.documentElement.dataset.edition = settings.edition;
}
function choose(k, v) {
  settings[k] = k === 'format' ? Number(v) : v;
  save(localStorage, settings); sync();
  work.set(now(), settings);
  dirty = true; kick();
}
bar.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.k) choose(b.dataset.k, b.dataset.v);
  else { work.danceNow(now()); kick(); }
});
addEventListener('keydown', e => { if (e.key === 'd' && !e.metaKey && !e.ctrlKey) { work.danceNow(now()); kick(); } });

sync();
reveal();
if (query.has('dance')) work.retarget(now(), query.get('dance'));
kick();

// for tests and screenshots
window.app = {
  work, settings, renderer,
  get drawn() { return drawn; },
  get shown() { return shown; },
  /** Stop the loop and show the motors as they will be `s` seconds from now. */
  still(s = 0) {
    cancelAnimationFrame(frame); clearTimeout(timer); frame = -1;
    paint(work.tracks.map(k => k.at(now() + s).a));
  },
  pose(angles) { cancelAnimationFrame(frame); clearTimeout(timer); frame = -1; paint(angles); },
};
