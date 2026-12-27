// The looks offered at the top of Settings. A preset is a set of values for rows of the settings panel (in the panel's
// units, by the rows' keys) over the clock's own (styles.js): what it does not name is the clock's own, or what its
// concentration gives. Nothing here needs a tank rebuild or a refill. `standard` is the clock as it is without a preset.
// Chosen by eye and by dev/preset-eval.mjs.
export const DEFAULT_PRESET = 'standard';
export const PRESETS = {
  standard: { name: 'Standard', tip: 'The clock\u2019s own look: glossy strokes with a fine ripple.', values: {} },
  smooth: { name: 'Smooth', tip: 'Closest to the real clock: soft, rounded drops with no ripple.', values: { conc: 1, drag: 22 } },
  honey: { name: 'Honey', tip: 'Thick, plump and unhurried, like warm honey.',
    values: { conc: 1.2, nu: 25, drag: 35, timeScale: 0.65, volumePerBlob: 250 } },
  jelly: { name: 'Jelly', tip: 'Small, bouncy beads that wobble as they land, then settle.',
    values: { conc: 1.4, drag: 10, nu: 22, volumePerBlob: 200 } },
  flow: { name: 'Flow', tip: 'Long streams that pour themselves into each stroke.',
    values: { conc: 1.5, span: 3, maxClaim: 8, hopTime: 0.36, volumePerBlob: 245 } },
};
/** a preset's name, or null for anything else */
export const presetName = v => typeof v === 'string' && Object.hasOwn(PRESETS, v) ? v : null;
