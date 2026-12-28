// The settings panel. Every row changes a real physical parameter (config.js PARAMS) or a controller option;
// the solver picks it up at its next step. Values here are in display units.
import { PARAMS, DEFAULTS, OV, W, DEPTH, DEPTH_SPEC, POOL_FILL, POOL_SHIFT, GRID, GRIDS, DEFAULT_GRID, SCALE, BLOB_SCALE } from './config.js';
import { CLOCKABLE } from './layout.js';
import { STYLE } from './styles.js';
import { SHAPES, POLARITIES } from './magnets.js';
import { CONCENTRATION, atConcentration, withSurfactant } from './fluid.js';
import { PRESETS, DEFAULT_PRESET, presetName } from './presets.js';

// What the user set, {preset, user: {preset name: {row: value}}} (config.js discards it all when VERSION changes).
const STORE = 'ferrofluid.store';
// Values for any row, also those without a control: written by the test tools only (tools/harness), never by the app.
const DEV = 'ferrofluid.dev';
const GAP = 30;           // kg/m^3, the carrier liquid stays this much lighter than the fluid

// The panel. key, name, unit, min, max, step, scale (display -> SI), tooltip; a choice is key, name, {value: {name, tip}}
// The ends are what the simulation survives (dev/settings-ends.mjs, SURVIVE=1), not what keeps every digit whole.
const FAR = ' At the far ends digits can fall apart.';
const GROUPS = [
  ['Fluid', [
    ['magnetism', 'Magnetism', '', -100, 100, 10, 1, 'How strongly the magnets grip. More: taller, pointier drops that stand apart. Less: low, soft, merging ones.' + FAR],
    ['tension', 'Surface tension', '%', 30, 300, 5, 1, 'More: rounder, tighter drops that pull into beads. Less: looser fluid that spreads and clings to the glass.'],
    ['thickness', 'Thickness', '%', 20, 500, 5, 1, 'Thin splashes and wobbles. Thick oozes and settles without a ripple.'],
  ]],
  ['Movement', [
    ['speed', 'Speed', '%', 10, 300, 5, 1, 'The pace of everything: how fast drops travel to their places and how fast the fluid flows and settles. Far up, only the magnets hurry and the fluid trails them.'],
    ['slug', 'Slug length', 'magnets', -1, 4, 1, 1, 'How long the travelling streams are: single drops, or long pours. Applies from the next time change.'],
    ['volumePerBlob', 'Blob size', 'mm\u00b3', 80, 500, 5, 1, 'How fat each dot and stroke is. Applies from the next time change. Big ones need more total fluid.' + FAR],
  ]],
  ['Tank', [
    ['magShape', 'Pole shape', SHAPES],
    ['poolHeight', 'Total fluid', 'mm', 4, 24, 0.5, 1, 'How much ferrofluid is in the tank, and the level it rests at. Takes effect when you refill the tank.' + FAR],
  ]],
];
// the sliders that run geometrically each way from the look's 100 % in the middle of the track
const CENTRED = ['tension', 'thickness', 'speed'];
// The physics and controller values under the panel's sliders (config.js PARAMS and the clock's options). No controls;
// set() takes them, for the test tools and the console. key, min, max, scale
const RAW = [
  ['conc', 0.3, 8], ['surfactant', 0, 5], ['Ms', 1, 40, 1e3], ['sigma', 5, 60, 1e-3], ['muR', 1.05, 7], ['rho', 1090, 1500],
  ['contactAngle', 30, 110], ['drag', 2, 200], ['nu', 2, 35, 1e-6], ['g', 2, 15], ['rhoCarrier', 950, 1350], ['H0', 50, 140, 1e3],
  ['timeScale', 0.1, 1.15], ['induced', 0, 4], ['hopTime', 0.1, 5], ['span', 1, 7], ['maxClaim', 1, 20], ['fallFrom', 0, 2],
  ['launchGap', 0, 12], ['slew', 2, 1500], ['polarity', POLARITIES],
];
export const SPECS = Object.fromEntries([
  ...GROUPS.flatMap(([group, rows]) => rows.map(([key, name, unit, min, max, step, scale, tip]) =>
    [key, typeof unit === 'object' ? { key, group, name, options: unit } : { key, group, name, unit, min, max, step, scale, tip }])),
  ...RAW.map(([key, min, max, scale = 1]) => [key, typeof min === 'object' ? { key, options: min, hidden: true } : { key, min, max, scale, hidden: true }]),
]);
const CLOCK_KEYS = ['volumePerBlob', 'hopTime', 'span', 'maxClaim', 'fallFrom', 'launchGap', 'slew'];      // the controller's
// the ramp time is given in ms, the controller wants a slew rate (current units per second)
SPECS.slew.to = SPECS.slew.from = v => 1300 / v;
// what the recipe values set; the lubrication drag (no row) goes with the concentration too
const DERIVED = { conc: ['Ms', 'muR', 'rho', 'nu'], surfactant: ['sigma', 'contactAngle'] };
// The combined sliders: each scales the values under it relative to the chosen look's, so that in the middle
// (`neutral`) the look is exactly as it comes. base: the look's value; x: the slider (a share, or steps for the slug).
// (much over 2.5 vol % the spikes come out a few cells wide, and break into grid-scale crumbs)
const CONC_LOW = 0.3, CONC_HIGH = 2.5;       // vol %
const CONC_BARS = 2.1;        // the bar poles' spikes are finer still
const WEAK_POLE = 0.35;       // the share of their strength the magnets lose at the low end: the fluid is barely held
// surface tension beyond this needs shorter substeps, or its shortest waves grow into a hatching over the fluid (N/m)
const SIGMA_SAFE = 0.0285;
const NU_MAX = 27;            // mm2/s
const within = (v, key) => Math.min(SPECS[key].max, Math.max(SPECS[key].min, v));
const KNOBS = {
  // from the look's concentration (in the middle) to the same two ends under every look: barely held (the magnets give
  // way too, in the lower half), and spikes
  magnetism: { neutral: 0, of: { conc: (base, x) => base + (x > 0 ? CONC_HIGH - base : base - CONC_LOW) * x / 100,
    H0: (base, x) => base * (1 + WEAK_POLE * Math.min(x, 0) / 100) } },
  // (the wetting angle stays: raised with the tension it left the colon's dots and whole digits without fluid)
  tension: { neutral: 100, of: { sigma: (base, x) => within(base * x / 100, 'sigma') } },
  // (the in-plane viscosity goes less far: above about 27 mm2/s the solver's surface breaks up)
  thickness: { neutral: 100, of: { nu: (base, x) => Math.min(NU_MAX, base * Math.sqrt(x / 100)), drag: (base, x) => within(base * x / 100, 'drag') } },
  // half of it is time itself (which the fluid cannot fail to keep up with), half the controller's pace: hopTime s per
  // magnet, current ramp time. Time cannot run much faster than the looks' own (the cost of its substeps): from there up
  // the pace carries the rest. Slower also spaces the slugs out (launchGap s).
  speed: { neutral: 100, of: { timeScale: (base, x) => within(base * Math.sqrt(x / 100), 'timeScale'),
    hopTime: (base, x, look) => within(base * pace(x, look('timeScale')), 'hopTime'),
    slew: (base, x, look) => base * pace(x, look('timeScale')),     // (given as the ramp's time, ms)
    launchGap: (base, x) => base + Math.max(0, 100 / x - 1) } },
  slug: { neutral: 0, of: { span: (base, x) => within(base + x, 'span'), maxClaim: (base, x) => within(Math.round(base * (1 + 0.35 * x)), 'maxClaim') } },
};
/** the travel and ramp times at speed x %, as a share of the look's: what is left of the speed after time itself */
const pace = (x, ts) => within(ts * Math.sqrt(x / 100), 'timeScale') / ts / (x / 100);
for (const k in KNOBS) SPECS[k].knob = KNOBS[k];
const governs = key => KNOBS[key] ? Object.keys(KNOBS[key].of).flatMap(k => [k, ...DERIVED[k] ?? []]) : DERIVED[key] ?? [];
const knobOf = key => Object.keys(KNOBS).find(k => key in KNOBS[k].of);
// the pole shapes under which the clock's digits stay whole (dev/settings-ends.mjs)
const HOLDS_DIGITS = ['style', 'wide', 'barH', 'barV'];
const CLOCK_ROWS = ['slug', 'volumePerBlob'];      // no effect by hand (speed also sets the pace of time)
// shown as they are on this grid: [factor, decimals] (stored as for the 14 mm magnet)
const ON_GRID = { volumePerBlob: [BLOB_SCALE, 0] };

// A centred slider's track is -100..100: logarithmic from the neutral value to either end, to the row's step.
const fromPos = (s, p) => Math.round(s.knob.neutral * ((p < 0 ? s.min : s.max) / s.knob.neutral) ** (Math.abs(p) / 100) / s.step) * s.step;
const toPos = (s, v) => Math.round(100 * Math.sign(v - s.knob.neutral) * Math.log(v / s.knob.neutral) / Math.log((v < s.knob.neutral ? s.min : s.max) / s.knob.neutral)) || 0;
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const readJSON = key => { try { const d = JSON.parse(localStorage.getItem(key)); return d && typeof d === 'object' ? d : null; } catch { return null; } };
const sane = (data, take = () => true) => {
  const out = {};
  for (const [k, v] of Object.entries(data && typeof data === 'object' ? data : {})) {
    const s = Object.hasOwn(SPECS, k) && SPECS[k];
    if (s && take(s) && (s.options ? typeof v === 'string' && Object.hasOwn(s.options, v) : typeof v === 'number' && v >= s.min && v <= s.max)) out[k] = v;
  }
  return out;
};
// Only what the user set is stored: the preset chosen, and under each preset's name what was changed while it was chosen.
// Total fluid is the tank's, not a look's: it is kept with the chosen look's changes, and moves with the choice.
function readStore() {
  const d = readJSON(STORE);
  return { preset: presetName(d?.preset) ?? DEFAULT_PRESET,
    changes: Object.fromEntries(Object.keys(PRESETS).map(n => [n, sane(d?.user?.[n], s => !s.hidden)])) };
}

/**
 * overrides: controller options from the URL (they win and are not stored).
 * onClock(key, value) applies a controller option; onRefill() refills the tank;
 * onTank({depth} or {grid}) rebuilds the tank (the page reloads).
 */
export function createSettings({ root, button, overrides = {}, preset: asked, onClock, onRefill, onTank, onToggle, quality, onQuality }) {
  const store = readStore();
  // the look chosen, and what the user has changed of it
  let preset = store.preset, user = store.changes[preset];
  function pick(name) {
    const { poolHeight } = user;
    delete user.poolHeight;
    preset = name;
    user = store.changes[name];
    if (poolHeight !== undefined) user.poolHeight = poolHeight;
  }
  pick(presetName(asked) ?? preset);
  // the test tools' values: rows of the panel count as the user's, the others are held here and never stored
  const dev = {};
  for (const [k, v] of Object.entries(sane(readJSON(DEV)))) (SPECS[k].hidden ? dev : user)[k] = v;
  const opts = {};
  const rows = {};
  let freeform = false;

  const si = key => CLOCK_KEYS.includes(key) ? opts[key] : PARAMS[key];
  const fromSI = (key, v) => SPECS[key].options ? v : SPECS[key].from ? SPECS[key].from(v) : v / SPECS[key].scale;
  const get = key => SPECS[key].knob ? user[key] ?? SPECS[key].knob.neutral
    : SPECS[key].options ? si(key) : +fromSI(key, si(key)).toPrecision(10);
  const toSI = (key, shown) => SPECS[key].options ? shown : SPECS[key].to ? SPECS[key].to(shown) : shown * SPECS[key].scale;
  const chosen = () => PRESETS[preset].values;
  const styleDefault = key => CLOCK_KEYS.includes(key) ? STYLE.clock[key]
    : key === 'poolHeight' ? Math.round((STYLE.params.poolHeight + POOL_SHIFT) * 2) / 2 : STYLE.params[key] ?? DEFAULTS[key];
  const defaultOf = key => key in chosen() ? toSI(key, chosen()[key]) : styleDefault(key);
  const overridden = key => CLOCK_KEYS.includes(key) ? key in overrides : key in OV;
  const styleValue = key => STYLE.params[key] ?? DEFAULTS[key];
  /** the properties the recipe gives the fluid now in force, SI */
  function recipe() {
    const base = Object.fromEntries(['Ms', 'muR', 'rho', 'nu', 'filmNu', 'sigma', 'contactAngle'].map(k => [k, styleValue(k)]));
    return { ...atConcentration(base, PARAMS.conc, CONCENTRATION), ...withSurfactant(base, PARAMS.surfactant) };
  }
  // what the look gives a value: the preset's (unless the recipe value above it has been set by hand), the recipe's, or
  // the clock's own
  function ofLook(key) {
    const row = Object.keys(DERIVED).find(k => DERIVED[k].includes(key));
    return row && !(key in chosen() && !(row in dev)) ? recipe()[key] : defaultOf(key);
  }
  /** the value in force, SI: as set, or the look's, moved by the combined slider over it */
  function valueOf(key) {
    const s = SPECS[key], own = s.hidden ? dev : user;
    if (key in own) return toSI(key, own[key]);
    const base = ofLook(key), knob = knobOf(key);
    if (key === 'conc' && knob in user && /^bar/.test(user.magShape)) return Math.min(CONC_BARS, KNOBS[knob].of[key](base, user[knob]));
    if (!knob || !(knob in user) || user[knob] === KNOBS[knob].neutral) return base;     // exactly the look
    // (in the panel's units, where the limits are)
    return toSI(key, KNOBS[knob].of[key](fromSI(key, base), user[knob], k => fromSI(k, ofLook(k))));
  }
  function write(key, value) {             // value in SI
    if (CLOCK_KEYS.includes(key)) { opts[key] = value; onClock(key, value); } else PARAMS[key] = value;
  }
  // every value, worked out afresh. The recipe's two inputs first: the rest of the fluid follows from them.
  function resolve() {
    const keys = Object.keys(SPECS).filter(k => !SPECS[k].knob && !overridden(k));
    for (const k of keys) if (DERIVED[k]) write(k, valueOf(k));
    for (const k of keys) if (!DERIVED[k]) write(k, valueOf(k));
    if (!('filmNu' in OV)) PARAMS.filmNu = recipe().filmNu;
    // (a very strong fluid is also a viscous one, past what the solver's surface takes)
    if (!('nu' in OV) && !('nu' in dev)) PARAMS.nu = Math.min(PARAMS.nu, NU_MAX * 1e-6);
    // a strong fluid loosened as well breaks up the same way, so there the Surface tension slider goes down less far: all
    // the way (to 30 %) up to 1.4 vol %, not at all from 2.3 up
    if (user.tension < 100 && !('sigma' in OV) && !('sigma' in dev)) {
      const least = STYLE.params.sigma * Math.min(1, 0.3 + 0.8 * Math.max(0, PARAMS.conc - 1.4));
      PARAMS.sigma = Math.max(PARAMS.sigma, Math.min(ofLook('sigma'), least));
    }
    if (!('dtSub' in OV)) PARAMS.dtSub = DEFAULTS.dtSub * Math.min(1, Math.sqrt(SIGMA_SAFE / PARAMS.sigma));
    // the carrier stays lighter than the fluid, whichever of the two was moved
    const max = PARAMS.rho - GAP;
    if (PARAMS.rhoCarrier > max) {
      PARAMS.rhoCarrier = max;
      if ('rhoCarrier' in dev) dev.rhoCarrier = Math.max(SPECS.rhoCarrier.min, max);
    }
  }
  function save() {
    const kept = Object.fromEntries(Object.entries(store.changes).filter(([, c]) => Object.keys(c).length));
    const data = { ...preset !== DEFAULT_PRESET && { preset }, user: kept };
    try {
      if (data.preset || Object.keys(kept).length) localStorage.setItem(STORE, JSON.stringify(data));
      else localStorage.removeItem(STORE);
    } catch { /* storage may be unavailable */ }
  }

  // (a combined slider's mark is its own position; the values under it have no row to mark)
  const changed = key => SPECS[key].knob ? get(key) !== SPECS[key].knob.neutral
    : SPECS[key].options ? si(key) !== defaultOf(key) : Math.abs(si(key) - defaultOf(key)) > Math.abs(defaultOf(key)) * 1e-9;

  function refresh() {
    for (const key in rows) {
      const s = SPECS[key], r = rows[key];
      if (s.options) {
        const v = si(key), shown = Object.hasOwn(s.options, v) ? v : defaultOf(key);
        r.input.value = shown;
        r.note.textContent = r.row.title = s.options[shown].tip
          + (key === 'magShape' && !HOLDS_DIGITS.includes(shown) ? ' Digits fall apart with this one: use Freeform.' : '');
        r.row.classList.toggle('changed', changed(key));
        continue;
      }
      const v = get(key), digits = (String(s.step).split('.')[1] || '').length;
      r.input.value = CENTRED.includes(key) ? toPos(s, v) : v;
      const [f, places] = ON_GRID[key] ?? [1, digits];
      r.output.textContent = key === 'slug' ? `${opts.span} magnet${opts.span === 1 ? '' : 's'}`
        : key === 'magnetism' ? (v ? `${v > 0 ? '+' : '\u2212'}${Math.abs(v)}` : '0')
        : `${(v * f).toFixed(places)}${s.unit ? ' ' + s.unit : ''}`;
      r.input.setAttribute('aria-valuetext', r.output.textContent);
      r.row.classList.toggle('changed', changed(key));
      if (CLOCK_ROWS.includes(key)) r.input.disabled = freeform;
    }
    // the pool's volume: level x width x the depth it fills
    rows.poolHeight.output.textContent = `${(PARAMS.poolHeight * W * POOL_FILL / 1000).toFixed(1)} mL (${PARAMS.poolHeight.toFixed(1)} mm)`;
    const moved = Object.keys(rows).some(k => k !== 'poolHeight' && !overridden(k) && changed(k));
    for (const name in looks) {
      looks[name].setAttribute('aria-pressed', String(name === preset));
      looks[name].classList.toggle('changed', name === preset && moved);
    }
    defaults.textContent = `Reset to ${PRESETS[preset].name}`;
  }
  function set(key, shown) {
    const s = SPECS[key];
    if (!s || (s.options ? !Object.hasOwn(s.options, shown) : !Number.isFinite(+shown))) return;
    let v = s.options ? shown : Math.min(s.max, Math.max(s.min, +shown));
    if (key === 'rhoCarrier') v = Math.min(v, PARAMS.rho / s.scale - GAP);
    (s.hidden ? dev : user)[key] = v;
    // a slider takes the values it governs with it
    for (const k of governs(key)) delete dev[k];
    resolve(); save(); refresh();
  }
  // the clock's own values (also those without a row), then everything with a row; the URL wins over both
  function apply() {
    for (const [k, v] of Object.entries(STYLE.params)) if (!(k in OV) && !(k === 'poleR' && 'POLE_R' in OV) && !(k === 'poleRet' && 'POLE_RET' in OV)) PARAMS[k] = v;
    for (const k of CLOCK_KEYS) if (overridden(k)) write(k, overrides[k]);
    resolve();
  }
  /** another look: its values, and whatever the user had changed of it before */
  function choose(name) {
    if (!presetName(name)) return;
    pick(name);
    for (const k in dev) delete dev[k];         // (values without a control must not stay on under another look)
    apply(); save(); refresh();
  }
  // back to the chosen preset as it comes
  function reset(key) {
    for (const k of key ? [key, ...governs(key)] : Object.keys(SPECS)) { delete user[k]; delete dev[k]; }
    resolve();
    // (a value the URL fixes shows the look's again after a reset, as ever)
    for (const k of key ? [key] : Object.keys(SPECS)) if (!SPECS[k].knob && overridden(k)) write(k, ofLook(k));
    save(); refresh();
    if (!key && (DEPTH !== DEPTH_SPEC.def || GRID !== DEFAULT_GRID)) onTank({ depth: DEPTH_SPEC.def, grid: DEFAULT_GRID });
  }

  // ---- panel
  const close = el('button', { type: 'button', textContent: 'Close', title: 'Close (Esc)' });
  const body = el('div', { className: 'rows' });
  // the tank build: applied when the slider is let go, by rebuilding the tank
  const depthIn = el('input', { type: 'range', id: 'set-depth', min: DEPTH_SPEC.min, max: DEPTH_SPEC.max, step: DEPTH_SPEC.step, value: DEPTH });
  const depthOut = el('output', { htmlFor: 'set-depth', title: 'Double-click to reset', textContent: `${DEPTH} mm` });
  const depthRow = el('div', { className: 'row', title: 'Gap between the glasses. Thin: flat, slow fluid. Thick: taller spikes. Refills the tank.' },
    el('label', { htmlFor: 'set-depth', textContent: 'Tank depth' }), depthOut, depthIn);
  depthRow.classList.toggle('changed', DEPTH !== DEPTH_SPEC.def);
  depthIn.oninput = () => { depthOut.textContent = `${depthIn.value} mm`; };
  depthIn.onchange = () => { if (+depthIn.value !== DEPTH) onTank({ depth: +depthIn.value }); };
  depthOut.ondblclick = () => { if (DEPTH !== DEPTH_SPEC.def) onTank({ depth: DEPTH_SPEC.def }); };
  const gridSet = el('div', { className: 'choice', title: 'Electromagnets behind the same panel. Changing it refills the tank.' },
    el('span', { textContent: 'Magnet grid' }));
  for (const name in GRIDS) {
    const b = el('button', { type: 'button', id: `grid-${name}`, textContent: name.replace('x', '×'), onclick: () => { if (name !== GRID) onTank({ grid: name }); } });
    b.setAttribute('aria-pressed', String(name === GRID));
    gridSet.append(b);
  }
  if (!CLOCKABLE) gridSet.append(el('p', { textContent: 'Digits need 17 columns: freeform only on this grid.' }));
  // the looks come first
  const looks = {};
  const lookSet = el('fieldset', { className: 'looks' }, el('legend', { textContent: 'Look' }));
  for (const [name, look] of Object.entries(PRESETS)) {
    looks[name] = el('button', { type: 'button', id: `preset-${name}`, onclick: () => choose(name) },
      el('strong', { textContent: look.name }), el('span', { textContent: look.tip }));
    lookSet.append(looks[name]);
  }
  body.append(lookSet);
  for (const [group, list] of GROUPS) {
    const section = el('fieldset', { className: group.toLowerCase() }, el('legend', { textContent: group }));
    for (const [key] of list) {
      const s = SPECS[key], id = `set-${key}`;
      if (s.options) {
        const input = el('select', { id, onchange: () => set(key, input.value) },
          ...Object.entries(s.options).map(([value, o]) => el('option', { value, textContent: o.name })));
        const note = el('p', { className: 'note' });
        const label = el('label', { htmlFor: id, textContent: s.name, title: 'Double-click to reset', ondblclick: () => reset(key) });
        const row = el('div', { className: 'row pick' }, label, input, note);
        section.append(row);
        rows[key] = { row, input, note };
        continue;
      }
      const centred = CENTRED.includes(key);
      const input = el('input', { type: 'range', id, min: centred ? -100 : s.min, max: centred ? 100 : s.max, step: centred ? 1 : s.step });
      const output = el('output', { htmlFor: id, title: 'Double-click to reset' });
      const row = el('div', { className: 'row', title: s.tip }, el('label', { htmlFor: id, textContent: s.name }), output, input);
      input.oninput = () => set(key, centred ? fromPos(s, +input.value) : input.value);
      output.ondblclick = () => reset(key);
      section.append(row);
      rows[key] = { row, input, output };
    }
    if (group === 'Tank') section.prepend(section.firstChild, depthRow, gridSet);
    if (group === 'Tank') section.append(el('button', { type: 'button', id: 'refill', textContent: 'Refill tank', title: 'Empty the panel back into a pool of the chosen level', onclick: () => onRefill() }));
    body.append(section);
  }
  const qualityButtons = {}, resolution = el('p', { id: 'resolution' });
  const qualitySet = el('div', { className: 'choice' }, el('span', { textContent: 'Render quality' }));
  for (const [name, label, tip] of [
    ['auto', 'Auto', 'Keeps 60 frames a second: lowers effects and then, while things move, resolution. A still picture is always refined.'],
    ['high', 'High', 'Always the display\u2019s resolution. Effects may be reduced; frames may drop.'],
    ['max', 'Maximum', 'Display resolution and every effect, whatever the frame rate.']]) {
    qualitySet.append(qualityButtons[name] = el('button', { type: 'button', id: `quality-${name}`, textContent: label, title: tip, onclick: () => {
      onQuality(name);
      for (const k in qualityButtons) qualityButtons[k].setAttribute('aria-pressed', String(k === name));
    } }));
    qualityButtons[name].setAttribute('aria-pressed', String(name === quality));
  }
  qualitySet.append(resolution);
  body.append(el('fieldset', { className: 'view' }, el('legend', { textContent: 'View' }), qualitySet));
  const defaults = el('button', { type: 'button', id: 'defaults', onclick: () => reset() });
  root.append(el('header', {}, el('h2', { textContent: 'Settings' }), close), body, el('footer', {}, defaults, el('a', { href: 'demos.html', id: 'demosLink', textContent: 'How it works (live demos)' })));

  function toggle(open = root.hidden) {
    root.hidden = !open;
    button.setAttribute('aria-pressed', String(open));
    if (open) refresh(); else if (root.contains(document.activeElement)) button.focus();
    onToggle?.(open);
  }
  close.onclick = () => toggle(false);
  button.onclick = () => toggle();

  apply(); refresh();
  if (presetName(asked)) save();          // (a link to a preset chooses it)

  return {
    specs: SPECS, set, get, reset, choose, toggle, refresh,
    get preset() { return preset; },
    setResolution(text) { resolution.textContent = `Rendering at ${text}`; },
    get open() { return !root.hidden; },
    get options() { return opts; },
    setFreeform(on) { freeform = on; for (const k of CLOCK_ROWS) rows[k].row.closest('fieldset').classList.toggle('off', on); refresh(); },
    /** a copy of the controller's options, for a new controller */
    get clockOptions() { return { ...opts }; },
  };
}
