// The settings panel. Every row changes a real physical parameter (config.js PARAMS) or a controller option;
// the solver picks it up at its next step. Values here are in display units.
import { PARAMS, DEFAULTS, OV, DEPTH, DEPTH_SPEC, POOL_SHIFT, GRID, GRIDS, DEFAULT_GRID, SCALE, BLOB_SCALE } from './config.js';
import { CLOCKABLE } from './layout.js';
import { STYLES, DEFAULT_STYLE } from './styles.js';
import { SHAPES, POLARITIES } from './magnets.js';

const STORE = 'ferrofluid.settings.v2', OLD_STORE = 'ferrofluid.settings';   // v1 held changes to what is now 'spiky'
const MU0 = 4e-7 * Math.PI;
const GAP = 30;           // kg/m^3, the carrier liquid stays this much lighter than the fluid

// key, name, unit, min, max, step, scale (display -> SI), tooltip; a choice is key, name, {value: {name, tip}}
const GROUPS = [
  ['Fluid', [
    ['Ms', 'Magnetic strength', 'kA/m', 6, 20, 0.5, 1e3, 'Saturation magnetisation of the fluid. Stronger means sharper spikes.'],
    ['sigma', 'Surface tension', 'mN/m', 7, 22, 0.5, 1e-3, 'Holds the surface smooth. Higher means fewer, wider spikes.'],
    ['muR', 'Permeability', '', 1.3, 3.2, 0.1, 1, 'Relative permeability of the fluid.'],
    ['rho', 'Fluid density', 'kg/m³', 1100, 1400, 10, 1, 'The carrier liquid is kept lighter than this.'],
    ['contactAngle', 'Wetting angle', '°', 30, 110, 1, 1, 'Contact angle on the glass. Higher means the fluid wets it less.'],
    ['drag', 'Viscous drag', '1/s', 5, 60, 1, 1, 'Braking by the surrounding liquid.'],
    ['nu', 'Viscosity', 'mm²/s', 2, 30, 1, 1e-6, 'Internal viscosity of the fluid.'],
  ]],
  ['Environment', [
    ['g', 'Gravity', 'm/s²', 2, 15, 0.01, 1, 'Acts on the density difference only: the fluid is buoyed up by the carrier.'],
    ['rhoCarrier', 'Carrier liquid density', 'kg/m³', 950, 1350, 10, 1, 'The clear liquid around the fluid. Always below the fluid density.'],
    ['H0', 'Magnet strength', 'kA/m', 50, 140, 1, 1e3, 'Pole strength of every electromagnet at full current.'],
  ]],
  ['Simulation', [
    ['timeScale', 'Time speed', '×', 0.25, 1.15, 0.05, 1, 'Simulated seconds per second. Faster costs more graphics time.'],
    ['induced', 'Induced magnetisation boost', '×', 0, 4, 0.1, 1, 'Fluid memory of magnetism: 1 = theory, the default 3 is boosted.'],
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
    ['poolHeight', 'Pool level', 'mm', 6, 14, 0.5, 1, 'Height of the resting pool. Takes effect when you refill the tank.'],
  ]],
];
export const SPECS = Object.fromEntries(GROUPS.flatMap(([group, rows]) => rows.map(([key, name, unit, min, max, step, scale, tip]) =>
  [key, typeof unit === 'object' ? { key, group, name, options: unit } : { key, group, name, unit, min, max, step, scale, tip }])));
const MOVE_KEYS = ['span', 'maxClaim', 'fallFrom', 'launchGap', 'slew'];      // slug transport only
const CLOCK_KEYS = ['volumePerBlob', 'hopTime', ...MOVE_KEYS];
// the ramp time is shown in ms, the controller wants a slew rate (current units per second)
SPECS.slew.to = SPECS.slew.from = v => 1300 / v;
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
/** {style, user: {style: {key: value}}}: only what the user set is stored */
function readStore() {
  const data = readJSON(STORE), old = data ? null : readJSON(OLD_STORE);
  const user = {};
  for (const name in STYLES) user[name] = sane(data?.user?.[name]);
  if (old) user.spiky = sane(old);
  return { style: Object.hasOwn(STYLES, data?.style) ? data.style : DEFAULT_STYLE, user };
}

/**
 * overrides: controller options from the URL (they win and are not stored), style: the same for the style.
 * onClock(key, value) applies a controller option; onStyle(name) a change of style; onRefill() refills the tank;
 * onTank({depth} or {grid}) rebuilds the tank (the page reloads).
 */
export function createSettings({ root, button, style: urlStyle, overrides = {}, onClock, onStyle, onRefill, onTank, onToggle, intensity, onIntensity }) {
  const stored = readStore();
  // the Spiky transport (a blob per magnet) fails on the finer grids: there the clock runs Ferrolic, whatever is stored
  const styleOk = name => name === DEFAULT_STYLE || GRID === DEFAULT_GRID || !CLOCKABLE;
  let wanted = Object.hasOwn(STYLES, urlStyle) ? urlStyle : stored.style;
  let style = styleOk(wanted) ? wanted : DEFAULT_STYLE;
  let user = stored.user[style];
  const opts = {};
  const rows = {}, styleButtons = {};
  let freeform = false;

  const si = key => CLOCK_KEYS.includes(key) ? opts[key] : PARAMS[key];
  const fromSI = (key, v) => SPECS[key].options ? v : SPECS[key].from ? SPECS[key].from(v) : v / SPECS[key].scale;
  const get = key => SPECS[key].options ? si(key) : +fromSI(key, si(key)).toPrecision(10);
  const toSI = (key, shown) => SPECS[key].options ? shown : SPECS[key].to ? SPECS[key].to(shown) : shown * SPECS[key].scale;
  // whether this style's transport uses the option
  const applies = key => !MOVE_KEYS.includes(key) || STYLES[style].clock.mode === 'slug';
  const defaultOf = key => CLOCK_KEYS.includes(key) ? STYLES[style].clock[key] ?? STYLES[DEFAULT_STYLE].clock[key]
    : key === 'poolHeight' ? Math.round((STYLES[style].params.poolHeight + POOL_SHIFT) * 2) / 2 : STYLES[style].params[key] ?? DEFAULTS[key];
  const overridden = key => CLOCK_KEYS.includes(key) ? key in overrides : key in OV;

  function write(key, value) {             // value in SI
    if (CLOCK_KEYS.includes(key)) { opts[key] = value; if (applies(key)) onClock(key, value); } else PARAMS[key] = value;
  }
  function save() {
    try {
      localStorage.removeItem(OLD_STORE);
      if (wanted !== DEFAULT_STYLE || Object.values(stored.user).some(u => Object.keys(u).length)) localStorage.setItem(STORE, JSON.stringify({ style: wanted, user: stored.user }));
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
        r.row.classList.toggle('changed', v !== defaultOf(key));
        continue;
      }
      const v = get(key), digits = (String(s.step).split('.')[1] || '').length;
      r.input.value = v;
      const [f, places] = ON_GRID[key] ?? [1, digits];
      r.output.textContent = `${(v * f).toFixed(places)}${s.unit ? ' ' + s.unit : ''}`;
      r.row.classList.toggle('changed', Math.abs(si(key) - defaultOf(key)) > Math.abs(defaultOf(key)) * 1e-9);
      if (CLOCK_KEYS.includes(key)) r.input.disabled = freeform || !applies(key);
    }
    for (const name in styleButtons) styleButtons[name].setAttribute('aria-pressed', String(name === style));
    const dg = (PARAMS.rho - PARAMS.rhoCarrier) * PARAMS.g;
    lambda.textContent = `${(2e3 * Math.PI * Math.sqrt(PARAMS.sigma / dg)).toFixed(1)} mm`;
    mc.textContent = `${(criticalM() / 1e3).toFixed(2)} kA/m`;
  }
  function set(key, shown) {
    const s = SPECS[key];
    if (!s || (s.options ? !Object.hasOwn(s.options, shown) : !Number.isFinite(+shown))) return;
    let v = s.options ? shown : Math.min(s.max, Math.max(s.min, +shown));
    if (key === 'rhoCarrier') v = Math.min(v, PARAMS.rho / s.scale - GAP);
    user[key] = v;
    write(key, toSI(key, v));
    buoyancy(); save(); refresh();
  }
  // the style's own values (also those without a slider), then what the user has changed in it; the URL wins over both
  function apply() {
    const preset = STYLES[style];
    for (const [k, v] of Object.entries(preset.params)) if (!(k in OV) && !(k === 'poleR' && 'POLE_R' in OV) && !(k === 'poleRet' && 'POLE_RET' in OV)) PARAMS[k] = v;
    for (const k in SPECS) if (!overridden(k)) write(k, k in user ? toSI(k, user[k]) : defaultOf(k));
    for (const k of CLOCK_KEYS) if (overridden(k)) opts[k] = overrides[k];
    buoyancy();
  }
  function setStyle(name) {
    if (!Object.hasOwn(STYLES, name) || name === style || !styleOk(name)) return;
    style = wanted = name;
    user = stored.user[style];
    apply(); save(); refresh();
    onStyle(style);
  }
  function reset(key) {
    for (const k of key ? [key] : Object.keys(SPECS)) { delete user[k]; write(k, defaultOf(k)); }
    buoyancy(); save(); refresh();
    if (!key && (DEPTH !== DEPTH_SPEC.def || GRID !== DEFAULT_GRID)) onTank({ depth: DEPTH_SPEC.def, grid: DEFAULT_GRID });
  }

  // ---- panel
  const close = el('button', { type: 'button', textContent: 'Close', title: 'Close (Esc)' });
  const body = el('div', { className: 'rows' });
  const styles = el('fieldset', { className: 'style' }, el('legend', { textContent: 'Style' }));
  for (const [name, s] of Object.entries(STYLES)) {
    styles.append(styleButtons[name] = el('button', { type: 'button', id: `style-${name}`, textContent: s.name, onclick: () => setStyle(name), disabled: !styleOk(name) }));
  }
  if (!styleOk('spiky')) styles.append(el('p', { textContent: 'Spiky is calibrated for the 19×9 grid only.' }));
  body.append(styles);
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
  body.append(el('fieldset', { className: 'view' }, el('legend', { textContent: 'View' }),
    el('div', { className: 'row', title: 'Strength of the magnetic field view (G)' }, el('label', { htmlFor: 'set-field', textContent: 'Field view intensity' }), viewOut, viewIn)));
  const lambda = el('output', { id: 'lambdaC' }), mc = el('output', { id: 'critM' });
  const derived = el('dl', { title: 'Rosensweig instability threshold of a deep layer, with buoyancy-reduced gravity' },
    el('dt', {}, 'Critical spike spacing ', el('span', { textContent: 'λc' })), el('dd', {}, lambda),
    el('dt', {}, 'Critical magnetisation ', el('span', { textContent: 'Mc' })), el('dd', {}, mc));
  const defaults = el('button', { type: 'button', id: 'defaults', textContent: 'Reset to defaults', onclick: () => reset() });
  root.append(el('header', {}, el('h2', { textContent: 'Settings' }), close), body, el('footer', {}, derived, defaults));

  function toggle(open = root.hidden) {
    root.hidden = !open;
    button.setAttribute('aria-pressed', String(open));
    if (open) refresh(); else if (root.contains(document.activeElement)) button.focus();
    onToggle?.(open);
  }
  close.onclick = () => toggle(false);
  button.onclick = () => toggle();

  apply(); refresh();

  return {
    specs: SPECS, set, get, reset, toggle, refresh, setStyle,
    get style() { return style; },
    get open() { return !root.hidden; },
    get options() { return opts; },
    setFreeform(on) { freeform = on; for (const k of CLOCK_KEYS) rows[k].row.closest('fieldset').classList.toggle('off', on); refresh(); },
    /** the options the running style's transport takes, for a new controller */
    get clockOptions() { return Object.fromEntries(Object.entries(opts).filter(([k]) => applies(k))); },
  };
}
