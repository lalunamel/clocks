const QUERY = new URLSearchParams(globalThis.location?.search ?? '');
// Saved choices (settings, tank, quality, ...) last only as long as this: bump it with every change that reaches the
// user, so that nothing saved by an earlier version can act on a later one. A missing or different stored version
// discards everything saved, before anything reads it (this module is loaded first).
export const VERSION = '2026-12-27.fewer-settings';
export const VERSION_KEY = 'ferrofluid.version';
if (globalThis.location) try {
  if (localStorage.getItem(VERSION_KEY) !== VERSION) {
    // ('hours' is the 12 / 24 hour button; the old stores are all 'ferrofluid.*')
    for (const k of Object.keys(localStorage)) if (k.startsWith('ferrofluid.') || k === 'hours') localStorage.removeItem(k);
    sessionStorage.removeItem('ferrofluid.resume');
    localStorage.setItem(VERSION_KEY, VERSION);
  }
} catch { /* storage may be unavailable */ }
// The tank build is read once, when this module loads (URL, then storage); changing it reloads the page. Anything bad
// falls back to the default. (Node has no location: the tests get the defaults.)
export const TANK_KEY = 'ferrofluid.tank';
export const DEPTH_SPEC = { min: 4, max: 20, step: 1, def: 10 };
const stored = (() => { try { const d = globalThis.location && JSON.parse(localStorage.getItem(TANK_KEY)); return d && typeof d === 'object' ? d : {}; } catch { return {}; } })();
export const depthOk = v => typeof v === 'number' && v >= DEPTH_SPEC.min && v <= DEPTH_SPEC.max;
export const DEPTH = [QUERY.has('depth') ? +QUERY.get('depth') : NaN, stored.depth].find(depthOk) ?? DEPTH_SPEC.def;   // mm, between the glasses
// (at 10 mm: 8.2, 1.5 and 2; in thinner tanks they shrink in proportion)
export const POOL_FILL = DEPTH - Math.min(1.8, DEPTH * 18 / 100);    // mm, thickness of the resting pool
export const GLASS_GAP = Math.min(1.5, DEPTH * 15 / 100);            // mm from the front glass where its penalty starts
export const GLASS_ZONE = Math.min(2, DEPTH * 20 / 100);             // mm below that over which its friction comes in
// A thin tank's pool holds little: its resting level is raised so that there is enough for the digits (and lowered a
// little in a deep one). A deeper pool also yields more to a draw: the clock's first guess (it learns the rest).
export const POOL_SHIFT = DEPTH < 10 ? (10 - DEPTH) * 0.7 : (10 - DEPTH) * 0.15;                    // mm
export const DRAW_PRIOR = POOL_FILL / (10 - 1.8) * (1 + 0.015 * Math.max(0, DEPTH - 10));
export const DRAW_GAIN = 1 - 0.025 * Math.max(0, DEPTH - 12);      // and in a very deep one the draws are made gentler
// The self-field's correction for steep surfaces (SPEC.md, "Steep surfaces") follows PARAMS.farField, which the clock's parameters set (styles.js).
// ?feedback=far forces it on and ?feedback=off forces it off, in every page.
export const FEEDBACK = ['far', 'off'].find(v => v === QUERY.get('feedback')) ?? null;
// Magnet grids over the same panel. A finer grid has geometrically similar magnets: every length of a magnet (pole radius,
// standoff, return pole, cup ring) is in proportion to the pitch, at the same pole strength (the same iron in saturation).
// So the field pattern is the same, smaller: it pulls harder close by and reaches less far.
export const GRIDS = {
  '13x6': { cols: 13, rows: 6, pitch: 20, fill: 1 }, '19x9': { cols: 19, rows: 9, pitch: 14, fill: 1 },
  '25x12': { cols: 25, rows: 12, pitch: 10.5, fill: 1.25 }, '31x15': { cols: 31, rows: 15, pitch: 8.6, fill: 1.5 },
};
export const DEFAULT_GRID = '19x9';
export const gridOk = g => typeof g === 'string' && Object.hasOwn(GRIDS, g);
export const GRID = [QUERY.get('grid'), stored.grid].find(gridOk) ?? DEFAULT_GRID;
// ?tank=digit: the one-digit test tank (dev/README.md, "The one-digit tank"): one digit and a column of magnets either
// side of it, over the same cells, magnets, depth and resting pool level. For experiments; the app does not offer it. It
// needs a grid with digits. Its width, 192 cells, is a multiple of 64 like the full tank's, so that the 8 cell tiles (and
// their 2 x 2 groups) and all six levels of the self-field's pyramid come out in whole cells.
export const TANK = QUERY.get('tank') === 'digit' && GRID !== '13x6' ? 'digit' : 'full';
export const NX = TANK === 'digit' ? 192 : 640, NY = 320, DX = 0.42;     // sim grid, mm per cell
export const W = NX * DX, H = NY * DX;                // panel size, mm
const DIGIT_COLS = { '19x9': 5, '25x12': 6, '31x15': 7 };       // the digit's width in magnets, plus 2
export const COLS = TANK === 'digit' ? DIGIT_COLS[GRID] : GRIDS[GRID].cols;
export const { rows: ROWS, pitch: PITCH } = GRIDS[GRID];
export const NMAG = COLS * ROWS, SCALE = PITCH / 14;     // magnet size relative to the 14 mm grid
// Fluid per magnet goes with the magnet's area, times `fill`: surface tension does not shrink with the magnets, and on the
// finer grids thinner strokes beaded and broke (within half a minute), so they are given fatter ones.
export const BLOB_SCALE = SCALE * SCALE * GRIDS[GRID].fill;
// magnet pole geometry chosen for lateral reach (so that a blob follows a crossfade to the next coil, 14 mm away)
// Dev override: ?p={"sigma":0.03,"POLE_R":5} replaces any value below.
export const OV = (() => { try { return JSON.parse(QUERY.get('p') || '{}'); } catch { return {}; } })();
// (the NOM values are those of the 14 mm magnet; the solver evaluates that one and scales the distances)
export const POLE_Z_NOM = OV.POLE_Z ?? -3, POLE_BACK_NOM = OV.POLE_BACK ?? 25, RING_NOM = [6, 7];
export const POLE_Z = POLE_Z_NOM * SCALE;
// Pot magnet: this fraction of the flux returns through the outer steel cup (ring RING_IN..RING_OUT), which localises the field.
export const RING_IN = RING_NOM[0] * SCALE, RING_OUT = RING_NOM[1] * SCALE;
export const magX = c => (c - (COLS - 1) / 2) * PITCH;
export const magY = r => ((ROWS - 1) / 2 - r) * PITCH;
export const cellX = i => (i + 0.5 - NX / 2) * DX;
export const cellY = j => (NY / 2 - (j + 0.5)) * DX;
// Physical parameters, SI unless noted. Mutable at runtime.
export const PARAMS = {
  poleR: OV.POLE_R ?? 6, poleRet: OV.POLE_RET ?? 0.4,   // mm and fraction; the solver rebuilds its field table when they change
  // recipe (src/fluid.js): vol % magnetite, and surfactant in units of the usual dose. The settings derive Ms, muR, rho,
  // viscosity (conc) and sigma, contact angle (surfactant) from them; the solver reads those, not these.
  conc: 3.1, surfactant: 1,
  // magnet pole shape and polarity (src/magnets.js); 'style' is the parameters' own poleR / poleRet
  magShape: 'style', polarity: 'alike',
  Ms: 14e3, rho: 1210, rhoCarrier: 1050, sigma: 0.014, g: 9.81,
  // solver
  muR: 2.5,            // ferrofluid relative permeability (Langevin small-field slope and image factor)
  H0: 100e3,           // pole strength, A/m at current 1 (half the pole-face charge density)
  addedMass: 0.5,      // carrier added mass coefficient
  drag: 15,            // 1/s, bulk drag from the carrier liquid
  filmNu: 2.0e-7,      // m^2/s, lubrication drag 3 nu/h^2
  nu: 2e-5,            // m^2/s, in-plane viscosity
  hFilm: 3e-4,         // m, immobile precursor film (subtracted from stateTexture.r)
  contactAngle: 65,    // degrees, non-wetting
  contactM: 8e-5,      // m, range of the disjoining pressure above the precursor film
  // the wetted floor (solver/shaders.wgsl.js pressureWet): band height (mm, 0 = none), energy gained per area wetted in
  // units of sigma (1 - cos theta), range of the disjoining pressure there (m). Read when the solver is made.
  floorBand: 3, floorWet: 1, floorRange: 4e-4,
  deepH: 3e-3,         // m, depth beyond which wave speed stops growing (finite-depth correction, dynamics only)
  wetRef: 2e-4,        // m, mobile thickness above which a face is fully wet
  glassA: 200,          // Pa per mm^2, front-glass penalty
  selfScale: 1,        // diagnostic multiplier on the self field
  farField: 0,         // 1: the saturated self-field kernel at long range too (the app turns it on)
  mbFrac: 0.88,        // magnetisation (fraction of Ms) that converts surface charge back into charge height in the near field
  induced: 3.0,         // strength of the induced-magnetisation term (1 = second-order theory for a linear fluid at lambdaC)
  indSat: 6,           // saturation of (|k|h)^2 in that term
  indLo: 0.6, indHi: 0.85,  // the induced term acts only where the applied M/Ms at the glass is high (a holding coil)
  lambdaC: 4e-3,       // m, critical wavelength at which that strength is matched
  poolHeight: 8,         // mm, resting pool
  dtSub: 1 / 840,      // s, substep
  selfEvery: 7,        // substeps per self-field (and active tile) update
  fluxSteps: 1,        // transport sub-steps per momentum step
  timeScale: 1,        // simulated seconds per wall second
};
// ?wetting=old: the contact line as it was, the same on all of the glass (bit for bit), for comparisons
export const OLD_WETTING = QUERY.get('wetting') === 'old';
if (OLD_WETTING) PARAMS.floorBand = 0;
// small bodies off the pool are carried as free drops (drops.js); ?drops=old leaves them on the grid
export const FREE_DROPS = QUERY.get('drops') !== 'old';
export const DEFAULTS = { ...PARAMS };
for (const k in OV) if (k in PARAMS) PARAMS[k] = OV[k];
