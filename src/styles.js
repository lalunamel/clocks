// The two looks. 'spiky' is the original: a sharp, localised field, strong fluid, one blob per magnet. 'ferrolic' follows
// the real clock: a broader field and weaker fluid, so that neighbours join into smooth strokes, and fluid moved in slugs.
export const STYLES = {
  ferrolic: {
    name: 'Ferrolic',
    params: { conc: 2.1, Ms: 9.5e3, sigma: 0.019, induced: 1.2, poleR: 7, poleRet: 0, poolHeight: 8.5, farField: 1 },
    // span, maxClaim, fallFrom, launchGap, slew: how the slugs move (slug.js), adjustable in the settings
    clock: { mode: 'slug', volumePerBlob: 230, hopTime: 0.48, span: 2, maxClaim: 5, fallFrom: 0.75, launchGap: 0, slew: 40 },
  },
  spiky: {
    name: 'Spiky',
    params: { conc: 3.1, Ms: 14e3, sigma: 0.014, induced: 3, poleR: 6, poleRet: 0.4, poolHeight: 8, farField: 0 },
    clock: { mode: 'hop', volumePerBlob: 180, hopTime: 0.5 },
  },
};
export const DEFAULT_STYLE = 'ferrolic';
