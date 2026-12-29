import { VERSION, INKS, CYCLE, LEAD, SIM } from './config.js';
import { createSim } from './sim.js';
import { layout } from './digits.js';
import { VERSIONS } from './versions.js';

const canvas = document.getElementById('tank');
const msg = document.getElementById('msg');
const query = new URLSearchParams(location.search);
const manual = query.has('manual');   // tests drive time themselves

// settings are thrown away whenever the version changes
const KEY = 'ink-clock';
let settings = { version: VERSION, speed: 1, hour12: false, style: 2 };
try {
  const saved = JSON.parse(localStorage.getItem(KEY));
  if (saved?.version === VERSION) settings = { ...settings, ...saved };
  else localStorage.removeItem(KEY);
} catch { /* private mode */ }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* private mode */ } };

const fit = () => {
  const dpr = Math.min(devicePixelRatio || 1, 1.5);
  canvas.width = Math.round(innerWidth * dpr); canvas.height = Math.round(innerHeight * dpr);
};
fit();

let sim;
try { sim = await createSim(canvas); }
catch (e) { msg.textContent = e.message; throw e; }

// Time: `target` is the time the tank should show (ms), `now` is how far the simulation has got.
const chosen = () => VERSIONS.find(v => v.id === +(query.get('v') || settings.style)) || VERSIONS[1];
let style = chosen(), target, now, cycle = null, first, list = [], next = 0, active = [], half = 0.02, inkIx = 1;
const cycleOf = ms => Math.floor((ms / 1000 + LEAD) / CYCLE);
const startOf = c => (c * CYCLE - LEAD) * 1000;

function begin(c) {
  cycle = c;
  const at = new Date((c * CYCLE + 1) * 1000);
  let hh = at.getHours();
  if (settings.hour12) hh = hh % 12 || 12;
  const lay = layout(hh, at.getMinutes(), sim.size().aspect, style.kind === 'amount' ? 0.81 : 0.88);
  half = lay.half;
  inkIx = ((c - first) + 1) % INKS.length;
  sim.setDigits(lay.segs);
  sim.pourNext(inkIx);
  list = style.drops(lay, sim.size().aspect, c * 2654435761);
  next = 0; active = [];
}

// start again from a tank of the previous ink, at the beginning of time t's cycle
function restart(t, colourIndex = 0) {
  target = t;
  const c = cycleOf(t);
  first = c - colourIndex;
  sim.reset(colourIndex % INKS.length, style.kind);
  now = startOf(c);
  begin(c);
}

// concentrated dye: a falling drop swells as it pours in, a poured one travels along its stroke
function feed(d, u, dt) {
  d.age = u - d.t;
  const a = Math.min(1, d.age / d.dur), share = Math.min(dt, d.dur - (d.age - dt)) / d.dur;
  let mass = d.conc * Math.PI * d.r * d.r * 0.85;
  let rad = d.r * (0.4 + 0.6 * Math.sqrt(1 - (1 - a) ** 2));
  if (d.path) {
    const p = d.path, lens = p.slice(1).map((q, i) => Math.hypot(q[0] - p[i][0], q[1] - p[i][1]));
    const total = lens.reduce((s, l) => s + l, 0);
    let at = total * a, i = 0;
    while (i < lens.length - 1 && at > lens[i]) at -= lens[i++];
    const f = Math.min(1, at / (lens[i] || 1));
    d.x = p[i][0] + (p[i + 1][0] - p[i][0]) * f; d.y = p[i][1] + (p[i + 1][1] - p[i][1]) * f;
    mass = d.conc * total * 2 * d.r; rad = d.r;
    if (d.waver) {
      const t = total * a / d.waver + d.seed;
      d.x += d.waver * (0.6 * Math.sin(t * 0.83) + 0.4 * Math.sin(t * 1.97));
      d.y += d.waver * (0.6 * Math.sin(t * 1.13 + 2) + 0.4 * Math.sin(t * 1.61));
      rad = d.r * (1 + 0.45 * Math.sin(t * 2.3) + 0.25 * Math.sin(t * 5.1));
    }
  }
  d.grow = d.path ? 0.8 : Math.min(Math.max(0, rad - d.rad) / rad * 2 / dt, 6);
  d.rad = rad;
  d.amount = mass * share / (Math.PI * rad * rad * 0.85);
}

function step(dt) {
  const c = cycleOf(now + dt * 500);
  if (c !== cycle) begin(c);
  now += dt * 1000;
  const u = (now - startOf(cycle)) / 1000;
  while (next < list.length && list[next].t <= u) active.push({ ...list[next++], rad: 0 });
  for (const d of active) if (d.conc) feed(d, u, dt); else {
    d.age = u - d.t;
    const a = Math.min(1, d.age / d.dur);
    const rad = d.r * Math.sqrt(1 - (1 - a) ** 2);
    d.grow = Math.min((rad - d.rad) / Math.max(rad, 0.004) * 2 / dt, 6);   // d(area)/area per second
    d.rad = rad;
    d.amount = 1 - Math.exp(-dt * 40);
  }
  active = active.filter(d => d.age < d.dur);
  sim.step(dt, (now / 1000) % 3600, style.water(u), half, inkIx, active);
}

const ripples = () => active.filter(d => d.age < 0.9 && !d.path).map(d => [d.x, d.y, d.rad + d.age * 0.03, (1 - d.age / 0.9) * Math.min(1, d.r / 0.02)]);
const draw = () => sim.render((now / 1000) % 3600, ripples());

// run the simulation up to `target`, in small steps, a few per frame
function catchUp(maxSteps) {
  for (let i = 0; i < maxSteps && target - now > 1; i++) {
    const behind = (target - now) / 1000;
    step(Math.min(behind, behind > 0.5 ? SIM.maxDt : SIM.dt));
  }
}

const wallClock = () => {
  const t = query.get('t');
  if (!t) return Date.now();
  const [h, m, s = 0] = t.split(':').map(Number);
  return new Date().setHours(h, m, s, 0);
};

function start(t) {
  sim.resize(innerWidth / innerHeight);
  restart(t, cycle === null ? 0 : (inkIx + INKS.length - 1) % INKS.length);
}
start(wallClock());

// ---- controls ----
const nav = document.querySelector('nav');
const button = id => document.getElementById(id);
const SPEEDS = [1, 4, 12];
const ahead = () => settings.speed === 1 && target - Date.now() > 3000 && !query.has('t');
const label = () => {
  button('style').textContent = `${style.id} · ${style.name}`;
  button('speed').textContent = settings.speed !== 1 ? `${settings.speed}× time` : ahead() ? 'Back to now' : 'Live';
  button('hours').textContent = settings.hour12 ? '12 h' : '24 h';
};
const actions = {
  style: () => {
    query.delete('v');
    settings.style = style.id % VERSIONS.length + 1;
    style = chosen(); save(); label();
    restart(target, (inkIx + INKS.length - 1) % INKS.length);
  },
  next: () => { target = Math.max(target, startOf(cycleOf(target) + 1) + 9000); },
  speed: () => {
    // back to the real time after running ahead, on a fresh tank
    const back = () => restart(Date.now(), (inkIx + INKS.length - 1) % INKS.length);
    if (ahead()) back();
    else {
      settings.speed = SPEEDS[(SPEEDS.indexOf(settings.speed) + 1) % SPEEDS.length];
      if (settings.speed === 1 && Math.abs(target - Date.now()) > 3000) back();
      save();
    }
    label();
  },
  hours: () => { settings.hour12 = !settings.hour12; save(); label(); restart(target, (inkIx + INKS.length - 1) % INKS.length); },
  full: () => { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen(); },
};
for (const id in actions) button(id).onclick = e => { actions[id](); e.currentTarget.blur(); };
addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const id = { n: 'next', s: 'speed', h: 'hours', f: 'full', v: 'style' }[e.key.toLowerCase()];
  if (id) actions[id]();
});
label();
let idle;
const wake = () => { nav.classList.remove('idle'); clearTimeout(idle); idle = setTimeout(() => nav.classList.add('idle'), 2500); };
addEventListener('pointermove', wake); addEventListener('pointerdown', wake); wake();

let resizing;
addEventListener('resize', () => {
  clearTimeout(resizing);
  resizing = setTimeout(() => { fit(); start(target); }, 250);
});

// ---- loop ----
let last = performance.now(), busy = 0;
const frame = t => {
  const dt = Math.min(0.1, (t - last) / 1000);
  last = t;
  if (settings.speed === 1) {
    // live: follow the wall clock, unless "next change" has run ahead
    const real = wallClock0 + performance.now();
    if (real - target > 90000) restart(real, (inkIx + INKS.length - 1) % INKS.length);
    else if (real >= target) target = real;
    else target += dt * 1000;
  } else target += dt * 1000 * settings.speed;
  label();
  // never queue more work than the GPU has finished
  if (busy < 2) {
    catchUp(6);
    draw();
    busy++;
    sim.device.queue.onSubmittedWorkDone().then(() => busy--);
  }
  requestAnimationFrame(frame);
};
const wallClock0 = wallClock() - performance.now();
if (!manual) requestAnimationFrame(frame);

// hooks for tools/drive.mjs
window.__ink = {
  sim, settings,
  restart: (t, colour) => restart(t, colour),
  use: id => { settings.style = id; style = chosen(); },
  // advance by s tank seconds with step dt, then draw
  async advance(s, dt = SIM.dt) {
    const end = now + s * 1000;
    let k = 0;
    while (end - now > 1) {
      step(Math.min(dt, (end - now) / 1000));
      if (++k % 40 === 0) await sim.device.queue.onSubmittedWorkDone();
    }
    target = now;
    draw();
    await sim.device.queue.onSubmittedWorkDone();
  },
  state: () => ({ u: (now - startOf(cycle)) / 1000, ink: inkIx, cycle: cycle - first, clock: new Date(now).toTimeString().slice(0, 8), size: sim.size(), errors: sim.errors }),
  stats: () => sim.stats(inkIx),
};
