// What the two recipe sliders do to the fluid's properties. Pure arithmetic (checked in node).
// Both are anchored: at the style's own concentration and at surfactant 1 they return the style's values exactly.

/** Nominal volume fraction of magnetite in each style's fluid, vol % (Ms / 450 kA/m, magnetite's own saturation). */
export const CONCENTRATION = { ferrolic: 2.1, spiky: 3.1 };
const PARTICLE = 5170, BASE_OIL = 850;      // kg/m^3: magnetite, and the oil it is suspended in
const SHELL = 2.7;                          // the surfactant coat swells a 10 nm particle to about 2.7 times its volume
/** Rosensweig's form of Einstein's viscosity law for coated particles, relative to the bare oil; phi = magnetite fraction. */
export const thickening = phi => { const h = SHELL * phi; return 1 / (1 - 2.5 * h + 1.55 * h * h); };

/**
 * base: {Ms, rho, muR, nu, filmNu} at concentration c0 (vol %). Returns the same properties at concentration c.
 * Ms and the initial susceptibility muR - 1 go with the number of particles (dilute Langevin), so the Langevin curve keeps
 * its shape; density is that of the mixture; viscosity (and with it the lubrication drag) follows the particle crowding.
 */
export function atConcentration(base, c, c0) {
  const k = c / c0, phi = c / 100, phi0 = c0 / 100;
  const thick = thickening(phi) / thickening(phi0);
  const rho = base.rho + (PARTICLE - BASE_OIL) * (phi - phi0);
  return {
    Ms: base.Ms * k, muR: 1 + (base.muR - 1) * k, rho,
    nu: base.nu * thick * (base.rho / rho),                 // kinematic viscosity: viscosity over density
    filmNu: base.filmNu * thick * (base.rho / rho),
  };
}

/**
 * Surfactant s, in units of the default dose: surface tension falls along a saturating (Langmuir-like) curve from 1.4 times
 * the default with none towards a floor of 0.6 times it; the wetting angle goes from +15 to -15 degrees of the default.
 * (In a real ferrofluid it also keeps the particles from clumping: not modelled.)
 */
export function withSurfactant(base, s) {
  if (s === 1) return { sigma: base.sigma, contactAngle: base.contactAngle };
  return { sigma: base.sigma * (0.6 + 0.8 / (1 + s)), contactAngle: base.contactAngle + 15 * (1 - s) / (1 + s) };
}
