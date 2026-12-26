// The "How it works" page: one tank, one solver, five scenes. Only the chosen demo is simulated, and nothing is while
// the page or the tank is out of sight.
import { PARAMS, W, H } from '../config.js';
import { STYLES } from '../styles.js';
import { createSolver } from '../solver.js';
import { createRenderer } from '../renderer.js';
import { SCENES } from './scenes.js';

const $ = id => document.getElementById(id);
const canvas = $('view'), overlay = $('overlay'), chart = $('chart');
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

let device, context, solver, renderer, scene, t = 0, lastT = 0, inFlight = 0, visible = true;
let measuring = false, measuredAt = 0, shownAt = 0, generation = 0, timer = null;
const demos = { get scene() { return scene?.id; }, get t() { return t; }, frames: 0, get gpu() { return ctx.gpuMs(); }, ready: false };
window.demos = demos;

function fail(title, detail) {
  const box = $('message');
  box.hidden = false;
  box.replaceChildren(el('strong', { textContent: title }), detail);
}

// ---------------------------------------------------------------- what a scene can ask for
const ctx = {
  get solver() { return solver; },
  restart(keep = false) { if (!keep) scene.clear?.(); start(scene, false); },
  toggle(label, value, change) {
    const state = el('b', { textContent: value ? 'On' : 'Off' });
    const b = el('button', { type: 'button', className: 'toggle' }, label, state);
    b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', String(value)); b.setAttribute('aria-pressed', String(value));
    b.onclick = () => {
      value = !value; state.textContent = value ? 'On' : 'Off';
      b.setAttribute('aria-checked', String(value)); b.setAttribute('aria-pressed', String(value));
      change(value);
    };
    $('controls').append(b);
  },
  segmented(label, options, value, change) {
    const group = el('div', { className: 'segmented' });
    for (const [v, name] of options) {
      const b = el('button', { type: 'button', textContent: name });
      b.dataset.value = v; b.setAttribute('aria-pressed', String(v === value));
      b.onclick = () => { for (const o of group.children) o.setAttribute('aria-pressed', String(o === b)); change(v); };
      group.append(b);
    }
    $('controls').append(el('div', { className: 'control' }, el('span', { textContent: label }), group));
  },
  select(label, options, value, change) {
    const s = el('select', { ariaLabel: label }, ...options.map(([v, name]) => el('option', { value: v, textContent: name, selected: v === value })));
    s.onchange = () => change(s.value);
    $('controls').append(el('div', { className: 'control' }, el('span', { textContent: label }), s));
  },
  range(label, min, max, step, value, show, change) {
    const out = el('output', { textContent: show(value) }), input = el('input', { type: 'range', min, max, step, value, ariaLabel: label });
    input.oninput = () => { out.textContent = show(+input.value); change(+input.value); };
    $('controls').append(el('div', { className: 'control' }, el('span', { textContent: label }), input, out));
  },
  legend(gradient, ticks) {
    const bar = el('div', { className: 'scale' });
    bar.style.background = gradient;
    $('controls').append(el('div', {}, bar, el('div', { className: 'ticks' }, ...ticks.map(x => el('span', { textContent: x })))));
  },
  gpuMs: () => !timer ? 'not available' : timer.ms === null ? '-' : `${timer.ms.toFixed(1)} ms`,
};

// ---------------------------------------------------------------- GPU time of the solver's pass (timestamp queries)
function createTimer() {
  if (!device.features.has('timestamp-query')) return null;
  const set = device.createQuerySet({ type: 'timestamp', count: 2 });
  const resolve = device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
  const read = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  let busy = false;
  const self = {
    ms: null,
    desc: { timestampWrites: { querySet: set, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } },
    record(encoder) {
      if (busy) return false;
      encoder.resolveQuerySet(set, 0, 2, resolve, 0);
      encoder.copyBufferToBuffer(resolve, 0, read, 0, 16);
      return true;
    },
    collect(g) {
      busy = true;
      read.mapAsync(GPUMapMode.READ).then(() => {
        const [a, b] = new BigUint64Array(read.getMappedRange()), ms = Number(b - a) / 1e6;
        if (g === generation && ms >= 0 && ms < 1000) self.ms = self.ms === null ? ms : self.ms + (ms - self.ms) * 0.08;
        read.unmap(); busy = false;
      });
    },
  };
  return self;
}

// ---------------------------------------------------------------- scenes
const BASE = { ...PARAMS, ...STYLES.ferrolic.params };
function start(next, rebuild = true) {
  scene = next; generation++;
  Object.assign(PARAMS, BASE);
  Object.assign(solver.options, { sleep: true, smoother: 'normal' });
  t = 0; measuredAt = -1; measuring = false;
  if (timer) timer.ms = null;
  scene.setup(ctx);
  if (!rebuild) return;
  for (const b of $('tabs').children) b.setAttribute('aria-selected', String(b.dataset.id === scene.id)), b.setAttribute('aria-pressed', String(b.dataset.id === scene.id));
  $('title').textContent = scene.title;
  $('text').textContent = scene.text;
  $('controls').replaceChildren();
  scene.controls(ctx);
  chart.hidden = !scene.chart;
  chart.setAttribute('aria-label', scene.chartLabel ?? '');
  history.replaceState(null, '', `${location.pathname}${location.search}#${scene.id}`);
}

function camera() {
  const c = scene.camera, fov = 26 * Math.PI / 180;
  return { yaw: c.yaw ?? 0, pitch: c.pitch ?? 0.06, fov, target: c.target ?? [0, 0, 0],
    dist: renderer.fitDistance(fov, canvas.width / canvas.height) / (c.zoom ?? 1) };
}
function size(cv, cap) {
  const s = Math.min(devicePixelRatio || 1, cap), w = Math.max(1, Math.round(cv.clientWidth * s)), h = Math.max(1, Math.round(cv.clientHeight * s));
  const changed = cv.width !== w || cv.height !== h;
  if (changed) { cv.width = w; cv.height = h; }
  return [s, changed];
}
function drawOverlay(cam) {
  size(overlay, 1.5);
  const g = overlay.getContext('2d');
  g.clearRect(0, 0, overlay.width, overlay.height);
  if (!scene.draw) return;
  const k = overlay.width / canvas.width;
  const a = renderer.project(-W / 2, H / 2, 0, cam), b = renderer.project(W / 2, -H / 2, 0, cam);
  scene.draw(ctx, g, { x: a.x * k, y: a.y * k, w: (b.x - a.x) * k, h: (b.y - a.y) * k });
}
function panel() {
  if (scene.chart) {
    const [s] = size(chart, 2), g = chart.getContext('2d');
    g.setTransform(s, 0, 0, s, 0, 0);
    g.clearRect(0, 0, chart.clientWidth, chart.clientHeight);
    scene.chart(g, chart.clientWidth, chart.clientHeight);
  }
  $('readouts').replaceChildren(...scene.readouts(ctx).flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })]));
}

// ---------------------------------------------------------------- loop
function frame(now) {
  requestAnimationFrame(frame);
  const real = lastT ? (now - lastT) / 1000 : 1 / 60;
  if (inFlight >= 2) return;
  lastT = now;
  if (document.hidden || !visible) return;
  const dt = Math.min(real, 1 / 58);
  t += dt; demos.frames++;
  const g = generation, currents = scene.currents(t, ctx);
  solver.setCurrents(currents);
  if (size(canvas, 1.5)[1]) renderer.resize(canvas.width, canvas.height);
  const cam = camera(), encoder = device.createCommandEncoder();
  solver.step(encoder, dt, timer?.desc);
  const timed = timer?.record(encoder);
  renderer.render(encoder, context.getCurrentTexture().createView(), {
    stateTexture: solver.stateTexture, fieldBuffer: solver.field.buffer, fieldVersion: solver.field.version, currents, camera: cam, xray: 0, time: t, quality: 2,
    field: scene.field ? { intensity: 0.8, muR: PARAMS.muR, Ms: PARAMS.Ms, sigma: PARAMS.sigma, drhog: (PARAMS.rho - PARAMS.rhoCarrier) * PARAMS.g } : null,
  });
  device.queue.submit([encoder.finish()]);
  if (timed) timer.collect(g);
  inFlight++;
  device.queue.onSubmittedWorkDone().then(() => { inFlight--; });
  if (scene.measure && !measuring && t - measuredAt >= scene.every) {
    measuring = true; measuredAt = t;
    scene.measure(ctx).catch(e => console.error(e)).finally(() => { if (g === generation) measuring = false; });
  }
  drawOverlay(cam);
  if (now - shownAt > 200) { shownAt = now; panel(); }
}

async function init() {
  if (!navigator.gpu) return fail('WebGPU is not available', 'These demos run on the graphics processor through WebGPU. Open them in a current Chrome, Edge or Safari, over https or localhost.');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return fail('No graphics adapter found', 'The browser supports WebGPU but could not provide an adapter.');
  device = await adapter.requestDevice({ requiredFeatures: ['timestamp-query'].filter(f => adapter.features.has(f)) });
  device.addEventListener?.('uncapturederror', e => console.error(e.error.message));
  device.lost.then(info => { if (info.reason !== 'destroyed') fail('The graphics device was lost', 'Reload the page to try again.'); });
  const format = navigator.gpu.getPreferredCanvasFormat();
  context = canvas.getContext('webgpu');
  context.configure({ device, format, alphaMode: 'opaque' });
  Object.assign(PARAMS, BASE);
  solver = await createSolver(device, { demo: true });
  renderer = await createRenderer(device, canvas, format);
  timer = createTimer();
  new IntersectionObserver(es => { visible = es[es.length - 1].isIntersecting; }).observe($('stage'));
  for (const s of SCENES) {
    const b = el('button', { type: 'button', textContent: s.tab, onclick: () => start(s) });
    b.dataset.id = s.id; b.setAttribute('role', 'tab');
    $('tabs').append(b);
  }
  $('restart').onclick = () => ctx.restart();
  addEventListener('hashchange', () => { const s = SCENES.find(s => `#${s.id}` === location.hash); if (s && s !== scene) start(s); });
  start(SCENES.find(s => `#${s.id}` === location.hash) ?? SCENES[0]);
  demos.ready = true;
  requestAnimationFrame(frame);
}
init().catch(err => { console.error(err); fail('The demos could not start', String(err?.message || err)); });
