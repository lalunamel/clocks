// The five demos. Each runs the real solver; a scene says what the coils do, how to look at it and what to measure.
// ctx (made by main.js): {solver, renderer, restart(), setText(dt, dd), chart, toggle, segmented, select, range, legend}
import { PARAMS, NX, NY, DX, W, H, NMAG, COLS, DEPTH, magX, magY } from '../config.js';
import { createClock } from '../clock.js';
import { STYLES } from '../styles.js';
import { SHAPES } from '../magnets.js';
import { BOXES } from '../layout.js';
import { CONCENTRATION, atConcentration } from '../fluid.js';

const STYLE = STYLES.ferrolic;
const one = (row, col, v = 1) => { const c = new Float32Array(NMAG); c[row * COLS + col] = v; return c; };
const blobAt = (row, col, volume) => ({ x: magX(col), y: magY(row), volume });

// ---------------------------------------------------------------- a. the invisible film
const TX = NX / 8, TY = NY / 8;
const FILM_LO = 0.0005, FILM_HI = 0.35;       // mm: the colour scale (logarithmic); thicker than this is left as rendered
const RAMP = [[47, 62, 140], [44, 127, 184], [65, 182, 160], [180, 214, 90], [250, 190, 40], [225, 60, 40]];
function rampColor(t) {
  const x = Math.max(0, Math.min(0.999, t)) * (RAMP.length - 1), i = Math.floor(x), f = x - i;
  return RAMP[i].map((v, k) => Math.round(v + (RAMP[i + 1][k] - v) * f));
}
const film = {
  id: 'film', tab: 'Film', title: 'The invisible film',
  text: 'One magnet after another drags a blob to and fro. The colours show the very thin film it leaves on the glass (the renderer does not draw it), and the boxes mark the tiles the solver is computing: switch sleeping off and it computes all of them for the same picture.',
  camera: { pitch: 0, zoom: 1 },
  state: { sleep: true, show: true },
  controls(ctx) {
    ctx.toggle('Let quiet tiles sleep', film.state.sleep, v => { film.state.sleep = v; ctx.solver.options.sleep = v; });
    ctx.toggle('Show film and awake tiles', film.state.show, v => { film.state.show = v; });
    ctx.legend(`linear-gradient(to right, ${RAMP.map(c => `rgb(${c})`)})`, ['0.5 µm', '13 µm', '350 µm film']);
  },
  setup(ctx) {
    ctx.solver.options.sleep = film.state.sleep;
    ctx.solver.reset([blobAt(3, 4, 230)]);
    film.image = null; film.tiles = null; film.stats = null;
  },
  currents(t) {
    const c = new Float32Array(NMAG), u = Math.max(0, t - 1) / 0.5, k = Math.floor(u) % 20;
    const pos = k < 10 ? 4 + k : 24 - k, next = k < 10 ? pos + 1 : pos - 1, f = u - Math.floor(u);
    c[3 * COLS + pos] = t > 1 ? 1.3 * (1 - Math.min(1, Math.max(0, (f - 0.6) / 0.4))) : 1;
    if (t > 1) c[3 * COLS + next] = 1.3;
    return c;
  },
  every: 0.2,
  async measure(ctx) {
    const [h, flags, tiles] = [await ctx.solver.readHeight(), await ctx.solver.tileFlags(), await ctx.solver.activeTiles()];
    const img = new ImageData(NX, NY), lo = Math.log(FILM_LO), span = Math.log(FILM_HI) - lo;
    let volume = 0, area = 0;
    for (let k = 0; k < NX * NY; k++) {
      const v = h[k];
      if (v < FILM_LO || v > FILM_HI) continue;
      img.data.set([...rampColor((Math.log(v) - lo) / span), 210], 4 * k);
      if (((k / NX) | 0) < NY * 0.75) { volume += v * DX * DX; area += DX * DX; }
    }
    film.image = await createImageBitmap(img); film.tiles = flags;
    film.stats = { awake: 100 * tiles / (TX * TY), volume, area };
  },
  draw(ctx, g, rect) {
    if (!film.state.show || !film.image) return;
    g.imageSmoothingEnabled = false;
    g.drawImage(film.image, rect.x, rect.y, rect.w, rect.h);
    g.strokeStyle = 'rgba(20, 30, 60, .35)'; g.lineWidth = 1;
    const w = rect.w / TX, h = rect.h / TY;
    for (let j = 0; j < TY; j++) for (let i = 0; i < TX; i++) if (film.tiles[j * TX + i]) g.strokeRect(rect.x + i * w + 0.5, rect.y + j * h + 0.5, w - 1, h - 1);
  },
  readouts(ctx) {
    const s = film.stats;
    return [['Tiles awake', s ? `${s.awake.toFixed(0)} %` : '-'], ['Solver GPU time per frame', ctx.gpuMs()],
      ['Fluid lying in the film', s ? `${s.volume.toFixed(1)} mm³` : '-'], ['Area it covers', s ? `${(s.area / 100).toFixed(1)} cm²` : '-']];
  },
};

// ---------------------------------------------------------------- b. magnet shape
const LIT = [[2, 6], [2, 7], [2, 8], [2, 9], [4, 6], [5, 6], [6, 6], [4, 9], [5, 10], [4, 12], [2, 12]];
const shape = {
  id: 'shape', tab: 'Shape', title: 'Magnet shape',
  text: 'The same coils are lit with the same current; only the pole face differs. Flip between A and B and watch where neighbours join into one stroke and where they stay separate drops.',
  camera: { pitch: 0.02, zoom: 1.6, target: [0, 8, 0] },
  field: true,
  state: { a: 'style', b: 'ring', side: 'a', field: true, checker: false },
  controls(ctx) {
    const st = shape.state, options = Object.entries(SHAPES).map(([k, v]) => [k, v.name]);
    const apply = () => { PARAMS.magShape = st[st.side]; PARAMS.polarity = st.checker ? 'alternate' : 'alike'; };
    ctx.segmented('Showing', [['a', 'A'], ['b', 'B']], st.side, v => { st.side = v; apply(); });
    ctx.select('Shape A', options, st.a, v => { st.a = v; apply(); });
    ctx.select('Shape B', options, st.b, v => { st.b = v; apply(); });
    ctx.toggle('Checkerboard north / south', st.checker, v => { st.checker = v; apply(); });
    ctx.toggle('Field view', st.field, v => { st.field = v; shape.field = v; });
  },
  setup(ctx) {
    const st = shape.state;
    PARAMS.farField = 0;      // this comparison was set up without the clock's steep-surface correction
    PARAMS.magShape = st[st.side]; PARAMS.polarity = st.checker ? 'alternate' : 'alike';
    shape.field = st.field;
    ctx.solver.reset(LIT.map(([r, c]) => blobAt(r, c, 230)));
  },
  currents() { const c = new Float32Array(NMAG); for (const [r, col] of LIT) c[r * COLS + col] = 1; return c; },
  readouts() { return [['Pole face shown', SHAPES[shape.state[shape.state.side]].name]]; },
};

// ---------------------------------------------------------------- c. controller sensing
const TIMES = ['12:34', '20:08', '13:57', '09:41', '21:16', '10:50', '18:23', '07:46', '23:59', '11:11'];
const DIGITS = BOXES.filter(([a, b]) => a !== b);
const DIGIT_COLORS = ['#e8a33d', '#6fb1e0', '#8fd08a', '#d987c4'];
const sensing = {
  id: 'sensing', tab: 'Sensing', title: 'Controller sensing',
  text: 'With sensing on, the clock is told how much fluid sits on each magnet and tops up, drains and trims to match. Switched off it is told nothing and replays its moves assuming every magnet holds its share: watch digits grow thin or patchy over a few changes (each takes about 10 s).',
  camera: { pitch: 0.06, zoom: 1.1 },
  state: { on: true, history: { true: [], false: [] } },
  controls(ctx) {
    ctx.toggle('Volume sensing', sensing.state.on, v => { sensing.state.on = v; ctx.restart(true); });
  },
  setup(ctx) {
    ctx.solver.reset(null);
    sensing.clock = createClock(STYLE.clock);
    sensing.state.history[sensing.state.on] = [];
    sensing.n = -1; sensing.restAt = 0.6; sensing.volumes = null; sensing.busy = false; sensing.readAt = 0; sensing.last = -1;
  },
  clear() { sensing.state.history = { true: [], false: [] }; },
  currents(t, ctx) {
    const s = sensing, clock = s.clock;
    if (t - s.readAt > 0.25 && !s.busy) {
      s.busy = true; s.readAt = t;
      ctx.solver.readVolumes().then(v => { if (s.clock === clock) { s.volumes = v; s.busy = false; } });
    }
    // switch off: the controller is never handed the measurement (it is still read, for the chart)
    const currents = clock.update(Math.min(1 / 30, Math.max(0, t - s.last)), s.state.on ? s.volumes : null);
    s.last = t;
    if (clock.state.moving) s.restAt = t + 2.5;
    else if (t >= s.restAt && s.volumes) {
      if (s.n >= 0) s.record();
      s.n++; clock.setTime(TIMES[s.n % TIMES.length]); s.restAt = t + 2.5;
    }
    return currents;
  },
  record() {
    const cells = sensing.clock.targetCells(), v = sensing.volumes, V = sensing.clock.options.volumePerBlob;
    const share = DIGITS.map(([a, b]) => {
      const inside = i => i % COLS >= a && i % COLS <= b;
      let have = 0; for (let i = 0; i < 7 * COLS; i++) if (inside(i)) have += v[i];
      return have / (cells.filter(inside).length * V);
    });
    sensing.state.history[sensing.state.on].push({ time: TIMES[sensing.n % TIMES.length], share, empty: cells.filter(i => v[i] < 0.4 * V).length });
    if (sensing.state.history[sensing.state.on].length > 10) sensing.state.history[sensing.state.on].shift();
  },
  chart(g, w, h) {
    const rows = [[true, 'Sensing on'], [false, 'Sensing off']], rh = h / 2;
    g.font = '10px ui-monospace, Menlo, monospace';
    rows.forEach(([key, name], k) => {
      const top = k * rh + 16, bottom = (k + 1) * rh - 6, y = v => bottom - (Math.min(2, v) / 2) * (bottom - top), x = i => 30 + (i + 0.5) * (w - 36) / 10;
      g.fillStyle = key === sensing.state.on ? '#d9d7d1' : '#8d8c87';
      g.fillText(`${name}: fluid per digit, % of its share`, 6, k * rh + 11);
      g.strokeStyle = 'rgba(217,215,209,.18)'; g.fillStyle = '#8d8c87';
      for (const v of [0.5, 1, 1.5]) { g.beginPath(); g.moveTo(30, y(v)); g.lineTo(w - 4, y(v)); g.stroke(); g.fillText(`${v * 100}`, 6, y(v) + 3); }
      const hist = sensing.state.history[key];
      DIGIT_COLORS.forEach((color, d) => {
        g.strokeStyle = color; g.fillStyle = color; g.lineWidth = 1.5; g.beginPath();
        hist.forEach((e, i) => i ? g.lineTo(x(i), y(e.share[d])) : g.moveTo(x(i), y(e.share[d])));
        g.stroke();
        hist.forEach((e, i) => g.fillRect(x(i) - 2, y(e.share[d]) - 2, 4, 4));
        g.lineWidth = 1;
      });
    });
  },
  chartLabel: 'Fluid per digit over successive time changes, with sensing on and off',
  readouts() {
    const hist = sensing.state.history, line = h => h.length ? `${(h.reduce((s, e) => s + e.empty, 0) / h.length).toFixed(1)} (${h.length} changes)` : '-';
    return [['Time shown', sensing.clock?.state.time ?? '-'], ['Nearly empty magnets per time, on', line(hist.true)], ['Nearly empty magnets per time, off', line(hist.false)]];
  },
};

// ---------------------------------------------------------------- d. front glass
const GLASS = { conc: 6, volume: 900, row: 3, col: 9 };
const glass = {
  id: 'glass', tab: 'Glass', title: 'The front glass is a spring',
  text: 'The model has no wall 10 mm out, only a pressure that pushes back harder the further fluid rises past 8.5 mm. The side view below shows how far the spikes get: make it softer or stiffer. (This needs a 6 % fluid on a big blob; the clock’s 2 % fluid never reaches the glass.)',
  camera: { pitch: 0.06, zoom: 3.2, target: [0, magY(3), 0] },
  state: { stiffness: 200 },
  controls(ctx) {
    ctx.range('Stiffness (Pa per mm²)', Math.log10(10), Math.log10(2000), 0.05, Math.log10(glass.state.stiffness),
      v => Math.round(10 ** v) + (Math.abs(10 ** v - 200) < 6 ? ' (clock)' : ''), v => { glass.state.stiffness = Math.round(10 ** v); PARAMS.glassA = glass.state.stiffness; glass.peak = 0; });
  },
  setup(ctx) {
    const base = { ...PARAMS };
    Object.assign(PARAMS, atConcentration(base, GLASS.conc, CONCENTRATION.ferrolic));
    PARAMS.glassA = glass.state.stiffness;
    PARAMS.farField = 0;      // (a 6 % fluid, set up without the clock's steep-surface correction)
    ctx.solver.reset([blobAt(GLASS.row, GLASS.col, GLASS.volume)]);
    glass.profile = null; glass.peak = 0;
  },
  currents() { return one(GLASS.row, GLASS.col, 1.3); },
  every: 0.2,
  async measure(ctx) {
    const h = await ctx.solver.readHeight(), profile = new Float32Array(NX);
    let past = 0, volume = 0;
    for (let j = 0; j < NY * 0.75; j++) for (let i = 0; i < NX; i++) {
      const v = h[j * NX + i];
      profile[i] = Math.max(profile[i], v); volume += v; if (v > DEPTH) past += v - DEPTH;
    }
    glass.profile = profile; glass.past = 100 * past / volume; glass.max = Math.max(...profile); glass.peak = Math.max(glass.peak, glass.max);
  },
  chart(g, w, h) {
    const x0 = magX(GLASS.col) - 20, x1 = magX(GLASS.col) + 20, top = 17;      // mm window, mm of height shown
    const y = v => h - 14 - v / top * (h - 26), x = mm => (mm - x0) / (x1 - x0) * w;
    g.font = '10px ui-monospace, Menlo, monospace';
    g.fillStyle = 'rgba(120,170,220,.12)'; g.fillRect(0, y(DEPTH), w, y(0) - y(DEPTH));
    if (glass.profile) {
      g.fillStyle = '#b9b7b1'; g.beginPath(); g.moveTo(0, y(0));
      for (let i = 0; i < NX; i++) { const mm = (i + 0.5 - NX / 2) * DX; if (mm >= x0 && mm <= x1) g.lineTo(x(mm), y(glass.profile[i])); }
      g.lineTo(w, y(0)); g.closePath(); g.fill();
    }
    for (const [v, color, name, dash] of [[0, '#8d8c87', 'back glass', []], [8.5, '#c9a94a', 'spring from 8.5 mm', [4, 3]], [DEPTH, '#e0735a', 'front glass 10 mm', []]]) {
      g.strokeStyle = color; g.setLineDash(dash); g.beginPath(); g.moveTo(0, y(v)); g.lineTo(w, y(v)); g.stroke(); g.setLineDash([]);
      const ty = v === 8.5 ? y(v) + 11 : y(v) - 3;
      g.fillStyle = 'rgba(21,22,22,.85)'; g.fillRect(3, ty - 9, g.measureText(name).width + 4, 11);
      g.fillStyle = color; g.fillText(name, 5, ty);
    }
  },
  chartLabel: 'Side view of the fluid between the back and front glass',
  readouts() {
    return [['Highest point now', glass.profile ? `${glass.max.toFixed(1)} mm` : '-'], ['Highest since the last change', glass.profile ? `${glass.peak.toFixed(1)} mm` : '-'],
      ['Fluid beyond the glass plane', glass.profile ? `${glass.past.toFixed(1)} %` : '-']];
  },
};

// ---------------------------------------------------------------- e. smoothing
/** rms of the grid-scale part of the surface (fourth difference), µm, well inside the fluid and above the pool */
function roughness(h) {
  let sum = 0, n = 0;
  for (let j = 4; j < NY - 24; j++) for (let i = 4; i < NX - 4; i++) {
    let inside = true;
    for (const [a, b] of [[0, 0], [4, 0], [-4, 0], [0, 4], [0, -4], [3, 3], [-3, 3], [3, -3], [-3, -3]]) if (h[(j + b) * NX + i + a] < 1) { inside = false; break; }
    if (!inside) continue;
    const k = j * NX + i, d4 = s => h[k - 2 * s] - 4 * h[k - s] + 6 * h[k] - 4 * h[k + s] + h[k + 2 * s];
    sum += ((d4(1) + d4(NX)) / 16) ** 2; n++;
  }
  return n ? 1000 * Math.sqrt(sum / n) : null;
}
const SMOOTH_FROM = 4;      // s: the digits are well on their way, and there is moving fluid to see it on
const smoothing = {
  id: 'smoothing', tab: 'Smoothing', title: 'Smoothing the acceleration',
  text: 'Each step the solver blurs the newest push on the fluid by one cell, so that ripples the size of the grid cannot feed themselves. "Off" shows the failure it prevents, "Older" the stronger floor it used to have (dots on fluid that is moving). "Off" takes hold once the fluid has risen; Restart to repair it.',
  camera: { pitch: -0.5, yaw: 0.55, zoom: 3.6, target: [magX(3), magY(3), 0] },
  state: { mode: 'normal' },
  controls(ctx) {
    ctx.segmented('Smoother', [['normal', 'Normal'], ['floor', 'Older'], ['off', 'Off']], smoothing.state.mode, v => { smoothing.state.mode = v; });
  },
  setup(ctx) {
    ctx.solver.reset(null);
    smoothing.clock = createClock(STYLE.clock);
    smoothing.n = 0; smoothing.nextAt = 0.6; smoothing.last = 0; smoothing.volumes = null; smoothing.busy = false; smoothing.readAt = 0; smoothing.value = null;
  },
  currents(t, ctx) {
    const s = smoothing, clock = s.clock;
    ctx.solver.options.smoother = s.state.mode === 'off' && t < SMOOTH_FROM ? 'normal' : s.state.mode;
    if (t - s.readAt > 0.25 && !s.busy) {
      s.busy = true; s.readAt = t;
      ctx.solver.readVolumes().then(v => { if (s.clock === clock) { s.volumes = v; s.busy = false; } });
    }
    if (t >= s.nextAt) { clock.setTime(TIMES[s.n++ % TIMES.length]); s.nextAt = t + 16; }
    const c = clock.update(Math.min(1 / 30, Math.max(0, t - s.last)), s.volumes);
    s.last = t;
    return c;
  },
  every: 0.5,
  async measure(ctx) { smoothing.value = roughness(await ctx.solver.readHeight()); },
  readouts() { return [['Grid-scale roughness', smoothing.value === null ? '-' : `${smoothing.value.toFixed(0)} µm`]]; },
};

export const SCENES = [film, shape, sensing, glass, smoothing];
