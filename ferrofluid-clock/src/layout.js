// Where the digits go on the magnet grid in use. Pure data: no DOM, no GPU.
import { COLS, GRID, SCALE, TANK } from './config.js';

const FONT35 = [
  '111101101101111', '010110010010111', '111001111100111', '111001111001111', '101101111001001',
  '111100111001111', '111100111101111', '111001001001001', '111101111101111', '111101111001111',
];
// The larger digits are the same strokes stretched. (The 1 is drawn by hand: stretching would double its upright.)
const ONE = {
  4: '0010011000100010001000100111',
  5: '001000110000100001000010000100001000010001110',
};
function stretch(w, h) {
  const mid = (h - 1) / 2;
  return FONT35.map((g, d) => d === 1 ? ONE[w] : Array.from({ length: w * h }, (_, i) => {
    const x = i % w, y = (i / w) | 0;
    return g[(y === 0 ? 0 : y === mid ? 2 : y === h - 1 ? 4 : y < mid ? 1 : 3) * 3 + (x === 0 ? 0 : x === w - 1 ? 2 : 1)];
  }).join(''));
}
// digit size in magnets, first column of each digit, colon column and rows. Digits start on row 1.
const LAYOUTS = {
  '19x9': { w: 3, h: 5, cols: [1, 5, 11, 15], colon: 9, colonRows: [2, 4] },
  '25x12': { w: 4, h: 7, cols: [2, 7, 14, 19], colon: 12, colonRows: [3, 5] },
  '31x15': { w: 5, h: 9, cols: [3, 9, 17, 23], colon: 15, colonRows: [3, 7] },
};
export const CLOCKABLE = Object.hasOwn(LAYOUTS, GRID);      // digits need 17 columns
const FULL = LAYOUTS[GRID] ?? LAYOUTS['19x9'];
// the one-digit tank has the one digit, a column in from the wall, and no colon
const L = TANK === 'digit' ? { ...FULL, cols: [1], colon: null } : FULL;

export const FONT = L.w === 3 ? FONT35 : stretch(L.w, L.h), FONT_W = L.w, DIGIT_TOP = 1;
export const DIGIT_COL = L.cols, DIGIT_MID = DIGIT_TOP + (L.h - 1) / 2;
export const COLON = L.colon === null ? [] : L.colonRows.map(r => r * COLS + L.colon), COLON_GAP = L.colonRows[1] - L.colonRows[0];
// the digits and the colon, as column spans
export const BOXES = !CLOCKABLE ? [] : (TANK === 'digit' ? [0] : [0, 1, -1, 2, 3]).map(d => d < 0 ? [L.colon, L.colon] : [L.cols[d], L.cols[d] + L.w - 1]);
// Rows from here down are too near the pool to work in: a strong coil there pumps fluid up out of it.
export const POOLSIDE = DIGIT_TOP + L.h;
// rows (or columns) that span the distance one does on the 14 mm grid
export const cells = n => Math.round(n / SCALE);
