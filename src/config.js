export const VERSION = '2';

// Palette in the order it is poured: each ink is light where the one before is dark.
export const INKS = [
  { name: 'porcelain', rgb: [240, 236, 226] },
  { name: 'sumi', rgb: [22, 23, 30] },
  { name: 'saffron', rgb: [233, 164, 40] },
  { name: 'indigo', rgb: [32, 48, 112] },
  { name: 'shell', rgb: [240, 202, 190] },
  { name: 'viridian', rgb: [14, 88, 80] },
];

export const CYCLE = 60;   // tank seconds per colour, one per minute
export const LEAD = 3;     // the next digits start this long before the minute turns

export const SIM = {
  velHeight: 270, dyeHeight: 900, dyeMaxPixels: 1.35e6,
  jacobi: 24, dt: 1 / 30, maxDt: 1 / 15,
};
