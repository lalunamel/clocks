export const NX = 640, NY = 320, DX = 0.42;           // sim grid, mm per cell
export const W = NX * DX, H = NY * DX, DEPTH = 10;    // panel size and tank depth, mm
export const COLS = 19, ROWS = 9, PITCH = 14, NMAG = COLS * ROWS;
// magnet pole geometry chosen for lateral reach (so that a blob follows a crossfade to the next coil, 14 mm away)
// Dev override: ?p={"sigma":0.03,"POLE_R":5} replaces any value below.
export const OV = (() => { try { return JSON.parse(new URLSearchParams(globalThis.location?.search ?? '').get('p') || '{}'); } catch { return {}; } })();
export const POLE_Z = OV.POLE_Z ?? -3, POLE_BACK = OV.POLE_BACK ?? 25;
// Pot magnet: this fraction of the flux returns through the outer steel cup (ring RING_IN..RING_OUT), which localises the field.
export const RING_IN = 6, RING_OUT = 7;
export const magX = c => (c - (COLS - 1) / 2) * PITCH;
export const magY = r => ((ROWS - 1) / 2 - r) * PITCH;
export const cellX = i => (i + 0.5 - NX / 2) * DX;
export const cellY = j => (NY / 2 - (j + 0.5)) * DX;
// Physical parameters, SI unless noted. Mutable at runtime.
export const PARAMS = {
  poleR: OV.POLE_R ?? 6, poleRet: OV.POLE_RET ?? 0.4,   // mm and fraction; the solver rebuilds its field table when they change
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
  deepH: 3e-3,         // m, depth beyond which wave speed stops growing (finite-depth correction, dynamics only)
  wetRef: 2e-4,        // m, mobile thickness above which a face is fully wet
  glassA: 200,          // Pa per mm^2, front-glass penalty
  selfScale: 1,        // diagnostic multiplier on the self field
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
export const DEFAULTS = { ...PARAMS };
for (const k in OV) if (k in PARAMS) PARAMS[k] = OV[k];
