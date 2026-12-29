// Pigments as smooth reflectance spectra, so mixes behave like paint (blue + yellow gives green), not light.
export const BANDS = 10;
const lambdas = Array.from({ length: BANDS }, (_, i) => 405 + i * 31);

// CIE 1931 fit (Wyman, Sloan, Shirley), then XYZ -> linear sRGB.
const g = (x, m, a, b) => Math.exp(-0.5 * ((x - m) * (x < m ? a : b)) ** 2);
const cmf = l => [
  1.056 * g(l, 599.8, 0.0264, 0.0323) + 0.362 * g(l, 442.0, 0.0624, 0.0374) - 0.065 * g(l, 501.1, 0.049, 0.0382),
  0.821 * g(l, 568.8, 0.0213, 0.0247) + 0.286 * g(l, 530.9, 0.0613, 0.0322),
  1.217 * g(l, 437.0, 0.0845, 0.0278) + 0.681 * g(l, 459.0, 0.0385, 0.0725),
];
const M = [[3.2406, -1.5372, -0.4986], [-0.9689, 1.8758, 0.0415], [0.0557, -0.2040, 1.0570]];
export const TO_RGB = (() => {
  const raw = M.map(row => lambdas.map(l => cmf(l).reduce((s, v, k) => s + v * row[k], 0)));
  return raw.map(r => { const sum = r.reduce((s, v) => s + v, 0); return r.map(v => v / sum); });
})();

const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };

function spectrum(rgb) {
  const target = rgb.map(lin), R = new Array(BANDS).fill(0.5);
  for (let it = 0; it < 6000; it++) {
    const err = TO_RGB.map((row, c) => row.reduce((s, w, i) => s + w * R[i], 0) - target[c]);
    for (let i = 0; i < BANDS; i++) {
      const smooth = R[Math.max(i - 1, 0)] + R[Math.min(i + 1, BANDS - 1)] - 2 * R[i];
      const grad = TO_RGB.reduce((s, row, c) => s + row[i] * err[c], 0);
      R[i] = Math.min(0.99, Math.max(0.004, R[i] - 0.5 * grad + 0.002 * smooth));
    }
  }
  return R;
}

export function oklab([r, g, b]) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

// Per pigment: K/S per band, plus its exact colour in OKLab and the spectral fit error to add back.
export function pigments(inks) {
  return inks.map(({ rgb }) => {
    const R = spectrum(rgb);
    const ks = R.map(r => (1 - r) ** 2 / (2 * r));
    const lab = oklab(rgb.map(lin));
    const fit = oklab(TO_RGB.map(row => Math.max(0, row.reduce((s, w, i) => s + w * R[i], 0))));
    return { ks, lab, off: lab.map((v, k) => v - fit[k]) };
  });
}
