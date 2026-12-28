// Lengths in millimetres, times in seconds. "Measured" = from the maker's photos or video, "guess" = not published.
export const VERSION = 1;                 // saved settings of any other version are discarded

export const FACE = { size: 400, depth: 45, lip: 2.6, gap: 2.0, recess: 0.8 }; // size published, the rest read off photos

// Solver grid over the digit block (the rest of the sheet never moves)
export const GRID = { nx: 512, ny: 768, h: 0.3 };

// Segment outlines in units of 0.16 mm, y down, traced as corner points from the maker's close-up. One digit is 395 x 618.
const top = [[5, 58], [8, 28], [20, 9], [40, 0], [300, 0], [280, 96], [165, 96]];
const right = [[325, 0], [350, 0], [372, 8], [388, 22], [395, 42], [395, 283], [367, 298], [295, 237], [295, 118]];
const left = [[4, 80], [103, 100], [103, 236], [33, 296], [4, 283]];
const flip = p => p.map(([x, y]) => [x, 618 - y]).reverse();
export const SEGMENTS = [top, right, flip(right), flip(top), flip(left), left,
  [[56, 309], [103, 258], [295, 258], [340, 309], [295, 360], [103, 360]]];           // a b c d e f g
export const DIGIT = { unit: 0.16, w: 395, h: 618, gapX: 78, gapY: 80 };
export const GLYPHS = { 0: 0x3f, 1: 0x06, 2: 0x5b, 3: 0x4f, 4: 0x66, 5: 0x6d, 6: 0x7d, 7: 0x07, 8: 0x7f, 9: 0x6f, ' ': 0 };

export const SHEET = {
  cavity: 6.0,        // cavity depth (guess, from the shading and the oblique photo)
  wall: 3.2,          // steepness of the cavity walls, rise over run (guess)
  pull: 24,           // how far full suction would pull the sheet into a segment without a floor
  thickness: 0.45,    // the visible face follows the underside smoothed over about this length (guess)
  wave: 0.6,          // wave speed, cells per step
  damping: 0.085,     // per step; about critical for one segment
  steps: 960,         // solver steps per second
};

// The pump draws the air out of the cavities at a limited rate: `x`, the share of air removed, follows these times (fitted to
// the video, see README). Suction stays low while the sheet is still free to follow and climbs once the cavity is nearly empty.
export const suction = x => 0.21 * x + 0.79 * x ** 12;
export const PUMP = { open: 0.09, sink: 0.26, leak: 1.25, leakFor: 0.72, vent: 0.20, spread: 0.06, turn: 1.1 }; // turn: on a change, new segments wait this long for old ones to let go
export const SHOW = { every: 30, hold: 5 };

export const COLOURS = {                  // linear reflectance
  peacock: [0.115, 0.178, 0.196],
  grey: [0.235, 0.238, 0.240],
  red: [0.390, 0.028, 0.023],
};

// The room: a base that is brighter above than below, plus broad lights (spherical Gaussians: direction, sharpness, radiance)
export const LIGHT = {
  up: [0.24, 0.25, 0.265], down: [0.17, 0.165, 0.157],
  lobes: [
    { dir: [-0.58, 0.72, 0.40], sharp: 24, rgb: [21.5, 21.0, 20.3] },    // large window, upper left
    { dir: [0.85, 0.25, 0.55], sharp: 3, rgb: [0.20, 0.21, 0.23] },    // the rest of the room
  ],
};
export const LEAN = 4.5 * Math.PI / 180;
