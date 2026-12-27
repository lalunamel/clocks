// Clock controller: drives coil currents only. The fluid does whatever physics makes it do. The transport is in slug.js;
// here are the digits of a time. Pure JS (no DOM, no GPU) so it can be unit tested in node.
import { COLS } from './config.js';
import { FONT, FONT_W, DIGIT_TOP, DIGIT_COL, COLON, CLOCKABLE } from './layout.js';
export { createSlugClock as createClock } from './slug.js';

/** '12:34', ' 9:05' or '9:05' (blank leading digit) -> Set of magnet indices. */
export function timeCells(str) {
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(str);
  if (!m) throw new Error(`bad time "${str}"`);
  // (the one-digit tank has one place for a digit: it shows the last of the four, the minutes' units)
  const digits = (m[1].padStart(2, ' ') + m[2]).slice(4 - DIGIT_COL.length);
  if (!CLOCKABLE) throw new Error('this magnet grid is too narrow for digits');
  const out = new Set(COLON);
  for (let d = 0; d < DIGIT_COL.length; d++) {
    if (digits[d] === ' ') continue;
    const g = FONT[+digits[d]];
    for (let k = 0; k < g.length; k++) if (g[k] === '1') out.add((DIGIT_TOP + ((k / FONT_W) | 0)) * COLS + DIGIT_COL[d] + (k % FONT_W));
  }
  return out;
}
