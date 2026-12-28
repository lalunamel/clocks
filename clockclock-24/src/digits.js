// Time -> 24 clocks. Angles in degrees, 0 = 12 o'clock, clockwise. A clock shows an unordered pair of hand angles.
export const N = 0, E = 90, S = 180, W = 270, PARK = 225;
export const COLS = 8, ROWS = 3, CLOCKS = COLS * ROWS;

const rd = [E, S], ld = [W, S], ur = [N, E], ul = [N, W], v = [N, S], ee = [E, E], ww = [W, W], sd = [S, S], nu = [N, N];
const idle = [PARK, PARK];
// Each digit: 3 rows of [left clock, right clock].
export const DIGITS = [
  [[rd, ld], [v, v], [ur, ul]],
  [[idle, sd], [idle, v], [idle, nu]],
  [[ee, ld], [rd, ul], [ur, ww]],
  [[ee, ld], [ee, ul], [ee, ul]],
  [[sd, sd], [ur, v], [idle, nu]],
  [[rd, ww], [ur, ld], [ee, ul]],
  [[rd, ww], [v, ld], [ur, ul]],
  [[ee, ld], [idle, v], [idle, nu]],
  [[rd, ld], [ur, ul], [ur, ul]],
  [[rd, ld], [ur, v], [ee, ul]],
];

/** The four displayed digits for an hour 0-23 and a minute. In 12 h format midnight and noon read 12. */
export function timeDigits(hour, minute, format = 24) {
  const h = format === 12 ? (hour % 12 || 12) : hour;
  return [h / 10 | 0, h % 10, minute / 10 | 0, minute % 10];
}

/** 24 angle pairs, row-major over the 8 x 3 grid. */
export function timePose(hour, minute, format = 24) {
  const d = timeDigits(hour, minute, format), out = new Array(CLOCKS);
  for (let k = 0; k < 4; k++)
    for (let r = 0; r < ROWS; r++)
      for (let c = 0; c < 2; c++) out[r * COLS + k * 2 + c] = DIGITS[d[k]][r][c];
  return out;
}
