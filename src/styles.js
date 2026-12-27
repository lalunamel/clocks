// The clock's look and behaviour, after a filmed Ferrolic clock: a broad field and a weak fluid, so that neighbouring
// magnets' blobs join into smooth strokes, and fluid moved in slugs. config.PARAMS holds the solver's base values (what
// the dev pages that do not take this run on); these go over them in the app and the demos.
export const STYLE = {
  params: { conc: 2.1, Ms: 9.5e3, sigma: 0.019, induced: 1.2, poleR: 7, poleRet: 0, poolHeight: 8.5, farField: 1 },
  // span, maxClaim, fallFrom, launchGap, slew: how the slugs move (slug.js), adjustable in the settings
  clock: { volumePerBlob: 230, hopTime: 0.48, span: 2, maxClaim: 5, fallFrom: 0.75, launchGap: 0, slew: 40 },
};
