// applied field and magnetic pressure of one coil (current I) at height h, along r. node dev/field.mjs [RET] [R] [H0] [Zpole]
const [RET = 0.4, R = 6, H0 = 85e3, ZP = -3, BACK = 25, Ms = 14e3] = process.argv.slice(2).map(Number);
const MU0 = 4e-7 * Math.PI, RI = 6, RO = 7;
function H(r, d) { let hr = 0, hz = 0;
  const ring = (r0, r1, q0) => { for (let a = 0; a < 24; a++) { const s = r0 + (a + .5) / 24 * (r1 - r0), dA = q0 * s * ((r1 - r0) / 24) * (2 * Math.PI / 48);
    for (let b = 0; b < 48; b++) { const th = (b + .5) / 48 * 2 * Math.PI, x = r - s * Math.cos(th), y = s * Math.sin(th), q = dA / Math.pow(x * x + y * y + d * d, 1.5); hr += x * q; hz += d * q; } } };
  ring(0, R, 1); if (RET) ring(RI, RO, -RET * R * R / (RO ** 2 - RI ** 2)); return [hr / (2 * Math.PI), hz / (2 * Math.PI)]; }
const a = 3 * 1.5 / Ms;
for (const h of [1, 3]) { let line = `h=${h}: `;
  for (let r = 0; r <= 20; r += 2) { const x = H(r, h - ZP), y = H(r, h - ZP + BACK), v = Math.hypot(x[0] - y[0], x[1] - y[1]) * H0, xi = a * v;
    const P = xi < 0.1 ? MU0 * Ms / a * xi * xi / 6 : MU0 * Ms / a * (xi + Math.log(1 - Math.exp(-2 * xi)) - Math.log(2 * xi));
    line += `${r}:${(v / 1000).toFixed(1)}k/${P.toFixed(0)}  `; }
  console.log(line); }
