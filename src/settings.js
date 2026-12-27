// The settings panel. Every row changes a real physical parameter (config.js PARAMS) or a controller option;
// the solver picks it up at its next step. Values here are in display units.
import { PARAMS, DEFAULTS, OV, W, DEPTH, DEPTH_SPEC, POOL_FILL, POOL_SHIFT, GRID, GRIDS, DEFAULT_GRID, SCALE, BLOB_SCALE } from './config.js';
import { CLOCKABLE } from './layout.js';
import { STYLE } from './styles.js';
import { SHAPES, POLARITIES } from './magnets.js';
import { CONCENTRATION, atConcentration, withSurfactant } from './fluid.js';
import { PRESETS, DEFAULT_PRESET, presetName } from './presets.js';

// (v2 is {user: {ferrolic: {...}}}. Its other entries, and the v1 store, held settings of a second style that is gone)
const STORE = 'ferrofluid.settings.v2', OLD_STORE = 'ferrofluid.settings';
const MU0 = 4e-7 * Math.PI;
const GAP = 30;           // kg/m^3, the carrier liquid stays this much lighter than the fluid

// key, name, unit, min, max, step, scale (display -> SI), tooltip; a choice is key, name, {value: {name, tip}}
const GROUPS = [
  ['Fluid', [
    // the two recipe rows move the ones below them; any of those can then be changed by hand
    ['conc', 'Particle concentration', 'vol %', 0.5, 8, 0.1, 1, 'Share of magnetic particles. Moves magnetic strength, density, permeability and viscosity together. Above about 4.5 % the spikes push past the front glass (the model\u2019s wall is soft).'],
    ['surfactant', 'Surfactant', '×', 0, 5, 0.25, 1, 'Lowers surface tension, down to a floor, and lets the fluid wet the glass a little more. In a real ferrofluid it also stops the particles clumping, which is not modelled.'],
    ['Ms', 'Magnetic strength', 'kA/m', 2, 40, 0.5, 1e3, 'Saturation magnetisation of the fluid. Stronger means sharper spikes.'],
    ['sigma', 'Surface tension', 'mN/m', 5, 35, 0.5, 1e-3, 'Holds the surface smooth. Higher means fewer, wider spikes.'],
    ['muR', 'Permeability', '', 1.1, 7, 0.1, 1, 'Relative permeability of the fluid.'],
    ['rho', 'Fluid density', 'kg/m³', 1090, 1500, 10, 1, 'The carrier liquid is kept lighter than this.'],
    ['contactAngle', 'Wetting angle', '°', 30, 110, 1, 1, 'Contact angle on the glass. Higher means the fluid wets it less.'],
    ['drag', 'Viscous drag', '1/s', 5, 60, 1, 1, 'Braking by the surrounding liquid.'],
    ['nu', 'Viscosity', 'mm²/s', 2, 35, 1, 1e-6, 'Internal viscosity of the fluid.'],
  ]],
  ['Environment', [
    ['g', 'Gravity', 'm/s²', 2, 15, 0.01, 1, 'Acts on the density difference only: the fluid is buoyed up by the carrier.'],
    ['rhoCarrier', 'Carrier liquid density', 'kg/m³', 950, 1350, 10, 1, 'The clear liquid around the fluid. Always below the fluid density.'],
    ['H0', 'Magnet strength', 'kA/m', 50, 140, 1, 1e3, 'Pole strength of every electromagnet at full current.'],
  ]],
  ['Simulation', [
    ['timeScale', 'Time speed', '×', 0.25, 1.15, 0.05, 1, 'Simulated seconds per second. Faster costs more graphics time.'],
    ['induced', 'Induced magnetisation boost', '×', 0, 4, 0.1, 1, 'Fluid memory of magnetism: 1 = theory, the default 1.2 is a little boosted.'],
  ]],
  ['Magnets', [
    ['magShape', 'Pole shape', SHAPES],
    ['polarity', 'Polarity', POLARITIES],
  ]],
  ['Clock', [
    ['volumePerBlob', 'Fluid per magnet', 'mm³', 130, 300, 5, 1, 'Fluid the clock aims to keep on each magnet. Applies from the next time change.'],
    ['hopTime', 'Travel time per magnet', 's', 0.2, 2.5, 0.01, 1, 'Longer is slower. Very short and the fluid cannot keep up. Applies from the next time change.'],
    ['span', 'Slug length', 'magnets', 1, 6, 1, 1, 'Magnets holding a travelling slug. 1 hands it over with no overlap, more stretches it out.'],
    ['maxClaim', 'Fluid per slug', 'cells', 1, 12, 1, 1, 'How many cells\u2019 worth of fluid one slug takes along. Applies from the next time change.'],
    ['fallFrom', 'Crossfade overlap', '\u00d7', 0, 2, 0.05, 1, 'How far through a step the magnet behind starts to let go, in steps. 0 lets go at once, over 1 it never quite does.'],
    ['launchGap', 'Delay between slugs', 's', 0, 4, 0.1, 1, 'Least time between two slugs leaving the pool. Applies from the next time change.'],
    ['slew', 'Current ramp time', 'ms', 5, 605, 2.5, 1, 'Time a coil takes to go from off to full: short is a sharp switch, long is soft.'],
  ]],
  ['Tank', [
    ['poolHeight', 'Total fluid', 'mm', 4, 24, 0.5, 1, 'How much ferrofluid is in the tank, and the level it rests at. Takes effect when you refill the tank.'],
  ]],
];
export const SPECS = Object.fromEntries(GROUPS.flatMap(([group, rows]) => rows.map(([key, name, unit, min, max, step, scale, tip]) =>
  [key, typeof unit === 'object' ? { key, group, name, options: unit } : { key, group, name, unit, min, max, step, scale, tip }])));
const CLOCK_KEYS = ['volumePerBlob', 'hopTime', 'span', 'maxClaim', 'fallFrom', 'launchGap', 'slew'];      // the controller's
// the ramp time is shown in ms, the controller wants a slew rate (current units per second)
SPECS.slew.to = SPECS.slew.from = v => 1300 / v;
// what the recipe rows set; the lubrication drag (no row) goes with the concentration too
const DERIVED = { conc: ['Ms', 'muR', 'rho', 'nu'], surfactant: ['sigma', 'contactAngle'] };
// shown as they are on this grid: [factor, decimals] (stored as for the 14 mm magnet)
const ON_GRID = { volumePerBlob: [BLOB_SCALE, 0], hopTime: [SCALE, 2], maxClaim: [1 / SCALE, 0] };

const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const readJSON = key => { try { const d = JSON.parse(localStorage.getItem(key)); return d && typeof d === 'object' ? d : null; } catch { return null; } };
const sane = data => {
  const out = {};
  for (const [k, v] of Object.entries(data && typeof data === 'object' ? data : {})) {
    const s = Object.hasOwn(SPECS, k) && SPECS[k];
    if (s && (s.options ? typeof v === 'string' && Object.hasOwn(s.options, v) : typeof v === 'number' && v >= s.min && v <= s.max)) out[k] = v;
  }
  return out;
};
/** The critical magnetisation of the instability with gravity alone as the restoring force, A/m. */
export const criticalM = () => Math.sqrt(2 / MU0 * (1 + 1 / PARAMS.muR) * Math.sqrt((PARAMS.rho - PARAMS.rhoCarrier) * PARAMS.g * PARAMS.sigma));
// Only what the user set is stored: the preset chosen, and under each preset's name what was changed while it was chosen
// (the standard one keeps the name its settings had before there were presets). Total fluid is the tank's, not a look's:
// it is kept with the standard settings whichever is chosen.
const entry = name => name === DEFAULT_PRESET ? 'ferrolic' : name;
function readStore() {
  const d = readJSON(STORE);
  return { preset: presetName(d?.preset) ?? DEFAULT_PRESET,
    changes: Object.fromEntries(Object.keys(PRESETS).map(n => [n, sane(d?.user?.[entry(n)])])) };
}

/**
 * overrides: controller options from the URL (they win and are not stored).
 * onClock(key, value) applies a controller option; onRefill() refills the tank;
 * onTank({depth} or {grid}) rebuilds the tank (the page reloads).
 */
export function createSettings({ root, button, overrides = {}, preset: asked, onClock, onRefill, onTank, onToggle, intensity, onIntensity, quality, onQuality }) {
  const store = readStore();
  let preset, user;             // the look chosen, and what the user has changed of it
  const shared = store.changes[DEFAULT_PRESET];
  function pick(name) {
    preset = name;
    user = store.changes[name];
    if (name === DEFAULT_PRESET) return;
    delete user.poolHeight;
    if ('poolHeight' in shared) user.poolHeight = shared.poolHeight;
  }
  pick(presetName(asked) ?? store.preset);
  const opts = {};
  const rows = {};
  let freeform = false;

  const si = key => CLOCK_KEYS.includes(key) ? opts[key] : PARAMS[key];
  const fromSI = (key, v) => SPECS[key].options ? v : SPECS[key].from ? SPECS[key].from(v) : v / SPECS[key].scale;
  const get = key => SPECS[key].options ? si(key) : +fromSI(key, si(key)).toPrecision(10);
  const toSI = (key, shown) => SPECS[key].options ? shown : SPECS[key].to ? SPECS[key].to(shown) : shown * SPECS[key].scale;
  const chosen = () => PRESETS[preset].values;
  const styleDefault = key => CLOCK_KEYS.includes(key) ? STYLE.clock[key]
    : key === 'poolHeight' ? Math.round((STYLE.params.poolHeight + POOL_SHIFT) * 2) / 2 : STYLE.params[key] ?? DEFAULTS[key];
  const defaultOf = key => key in chosen() ? toSI(key, chosen()[key]) : styleDefault(key);
  const overridden = key => CLOCK_KEYS.includes(key) ? key in overrides : key in OV;
  const styleValue = key => STYLE.params[key] ?? DEFAULTS[key];
  /** the properties a recipe gives, in SI (by default the one now in force) */
  function recipe(conc = PARAMS.conc, surfactant = PARAMS.surfactant) {
    const base = Object.fromEntries(['Ms', 'muR', 'rho', 'nu', 'filmNu', 'sigma', 'contactAngle'].map(k => [k, styleValue(k)]));
    return { ...atConcentration(base, conc, CONCENTRATION), ...withSurfactant(base, surfactant) };
  }
  const recipeRow = key => Object.keys(DERIVED).find(k => DERIVED[k].includes(key));
  // the value of a row nobody has set: the preset's (unless the user has moved the recipe row above it since), the
  // recipe's, or the clock's default
  function unset(key) {
    const row = recipeRow(key);
    return row && !(key in chosen() && !(row in user)) ? recipe()[key] : defaultOf(key);
  }
  // what a row shows with the preset as it comes: the mark of a changed row is against this
  const asChosen = key => !recipeRow(key) || key in chosen() ? defaultOf(key) : recipe(defaultOf('conc'), defaultOf('surfactant'))[key];
  const changed = key => SPECS[key].options ? si(key) !== asChosen(key) : Math.abs(si(key) - asChosen(key)) > Math.abs(asChosen(key)) * 1e-9;
  // after the recipe or a reset: rows without a value of their own follow it
  function follow() {
    for (const k of [...DERIVED.conc, ...DERIVED.surfactant, 'rhoCarrier']) if (!overridden(k)) write(k, k in user ? toSI(k, user[k]) : unset(k));
    if (!('filmNu' in OV)) PARAMS.filmNu = recipe().filmNu;
  }

  function write(key, value) {             // value in SI
    if (CLOCK_KEYS.includes(key)) { opts[key] = value; onClock(key, value); } else PARAMS[key] = value;
  }
  function save() {
    if (preset !== DEFAULT_PRESET) {
      if ('poolHeight' in user) shared.poolHeight = user.poolHeight; else delete shared.poolHeight;
    }
    const kept = {};
    for (const [name, c] of Object.entries(store.changes)) {
      const own = name === DEFAULT_PRESET ? c : Object.fromEntries(Object.entries(c).filter(([k]) => k !== 'poolHeight'));
      if (Object.keys(own).length) kept[entry(name)] = own;
    }
    const data = { ...preset !== DEFAULT_PRESET && { preset }, user: kept };
    try {
      localStorage.removeItem(OLD_STORE);
      if (data.preset || Object.keys(kept).length) localStorage.setItem(STORE, JSON.stringify(data));
      else localStorage.removeItem(STORE);
    } catch { /* storage may be unavailable */ }
  }
  // the carrier stays lighter than the fluid, whichever of the two was moved
  function buoyancy() {
    const max = PARAMS.rho - GAP;
    if (PARAMS.rhoCarrier <= max) return;
    PARAMS.rhoCarrier = max;
    if ('rhoCarrier' in user) user.rhoCarrier = Math.max(SPECS.rhoCarrier.min, max);
  }

  function refresh() {
    for (const key in rows) {
      const s = SPECS[key], r = rows[key];
      if (s.options) {
        const v = si(key), shown = Object.hasOwn(s.options, v) ? v : defaultOf(key);
        r.input.value = shown;
        r.note.textContent = r.row.title = s.options[shown].tip;
        r.row.classList.toggle('changed', changed(key));
        continue;
      }
      const v = get(key), digits = (String(s.step).split('.')[1] || '').length;
      r.input.value = v;
      const [f, places] = ON_GRID[key] ?? [1, digits];
      r.output.textContent = `${(v * f).toFixed(places)}${s.unit ? ' ' + s.unit : ''}`;
      r.row.classList.toggle('changed', changed(key));
      if (CLOCK_KEYS.includes(key)) r.input.disabled = freeform;
    }
    const dg = (PARAMS.rho - PARAMS.rhoCarrier) * PARAMS.g;
    // the pool's volume: level x width x the depth it fills
    rows.poolHeight.output.textContent = `${(PARAMS.poolHeight * W * POOL_FILL / 1000).toFixed(1)} mL (${PARAMS.poolHeight.toFixed(1)} mm)`;
    lambda.textContent = `${(2e3 * Math.PI * Math.sqrt(PARAMS.sigma / dg)).toFixed(1)} mm`;
    mc.textContent = `${(criticalM() / 1e3).toFixed(2)} kA/m`;
    const moved = Object.keys(SPECS).some(k => k !== 'poolHeight' && !overridden(k) && changed(k));
    for (const name in looks) {
      looks[name].setAttribute('aria-pressed', String(name === preset));
      looks[name].classList.toggle('changed', name === preset && moved);
    }
    defaults.textContent = preset === DEFAULT_PRESET ? 'Reset to defaults' : `Reset to ${PRESETS[preset].name}`;
  }
  function set(key, shown) {
    const s = SPECS[key];
    if (!s || (s.options ? !Object.hasOwn(s.options, shown) : !Number.isFinite(+shown))) return;
    let v = s.options ? shown : Math.min(s.max, Math.max(s.min, +shown));
    if (key === 'rhoCarrier') v = Math.min(v, PARAMS.rho / s.scale - GAP);
    user[key] = v;
    write(key, toSI(key, v));
    // moving a recipe slider takes the rows it governs with it
    if (DERIVED[key]) { for (const k of DERIVED[key]) delete user[k]; follow(); }
    buoyancy(); save(); refresh();
  }
  // the clock's own values (also those without a slider), then what the user has changed; the URL wins over both
  function apply() {
    for (const [k, v] of Object.entries(STYLE.params)) if (!(k in OV) && !(k === 'poleR' && 'POLE_R' in OV) && !(k === 'poleRet' && 'POLE_RET' in OV)) PARAMS[k] = v;
    for (const k in SPECS) if (!overridden(k)) write(k, k in user ? toSI(k, user[k]) : defaultOf(k));
    for (const k of CLOCK_KEYS) if (overridden(k)) opts[k] = overrides[k];
    follow();
    buoyancy();
  }
  /** another look: its values, and whatever the user had changed of it before */
  function choose(name) {
    if (!presetName(name)) return;
    if (preset !== DEFAULT_PRESET && 'poolHeight' in user) shared.poolHeight = user.poolHeight;
    pick(name);
    apply(); save(); refresh();
  }
  // back to the chosen preset as it comes
  function reset(key) {
    for (const k of key ? [key] : Object.keys(SPECS)) { delete user[k]; write(k, defaultOf(k)); if (DERIVED[k]) for (const d of DERIVED[k]) delete user[d]; }
    if (key && !DERIVED[key]) write(key, unset(key));       // one row goes back to what the recipe says
    follow();
    buoyancy(); save(); refresh();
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
      const input = el('input', { type: 'range', id, min: s.min, max: s.max, step: s.step });
      const output = el('output', { htmlFor: id, title: 'Double-click to reset' });
      const row = el('div', { className: 'row', title: s.tip }, el('label', { htmlFor: id, textContent: s.name }), output, input);
      input.oninput = () => set(key, input.value);
      output.ondblclick = () => reset(key);
      section.append(row);
      rows[key] = { row, input, output };
    }
    if (group === 'Tank') section.prepend(section.firstChild, depthRow, gridSet);
    if (group === 'Tank') section.append(el('button', { type: 'button', id: 'refill', textContent: 'Refill tank', title: 'Empty the panel back into a pool of the chosen level', onclick: () => onRefill() }));
    body.append(section);
  }
  // how strongly the field view is drawn (not a physical parameter)
  const viewIn = el('input', { type: 'range', id: 'set-field', min: 0.2, max: 1.2, step: 0.05, value: intensity });
  const viewOut = el('output', { htmlFor: 'set-field', textContent: `${Math.round(intensity * 100)}%` });
  viewIn.oninput = () => { viewOut.textContent = `${Math.round(viewIn.value * 100)}%`; onIntensity(+viewIn.value); };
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
  body.append(el('fieldset', { className: 'view' }, el('legend', { textContent: 'View' }),
    el('div', { className: 'row', title: 'Strength of the magnetic field view (G)' }, el('label', { htmlFor: 'set-field', textContent: 'Field view intensity' }), viewOut, viewIn),
    qualitySet));
  const lambda = el('output', { id: 'lambdaC' }), mc = el('output', { id: 'critM' });
  const derived = el('dl', { title: 'Rosensweig instability threshold of a deep layer, with buoyancy-reduced gravity' },
    el('dt', {}, 'Critical spike spacing ', el('span', { textContent: 'λc' })), el('dd', {}, lambda),
    el('dt', {}, 'Critical magnetisation ', el('span', { textContent: 'Mc' })), el('dd', {}, mc));
  const defaults = el('button', { type: 'button', id: 'defaults', textContent: 'Reset to defaults', onclick: () => reset() });
  root.append(el('header', {}, el('h2', { textContent: 'Settings' }), close), body, el('footer', {}, derived, defaults, el('a', { href: 'demos.html', id: 'demosLink', textContent: 'How it works (live demos)' })));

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
    setFreeform(on) { freeform = on; for (const k of CLOCK_KEYS) rows[k].row.closest('fieldset').classList.toggle('off', on); refresh(); },
    /** a copy of the controller's options, for a new controller */
    get clockOptions() { return { ...opts }; },
  };
}
