// Which settings do nearly the same thing? Each is run at a low and a high value in the one-digit tank (1, then 2, then 8),
// and what the eye would notice is measured; two settings overlap when their (high - low) changes point the same way.
//   node dev/settings-overlap.mjs run smooth 0 8       # settings 0..7 of ROWS below (about a minute); 'base' is always run
//   node dev/settings-overlap.mjs report smooth        # the table, from dev/out/overlap-smooth.json
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// [setting, low, high], in the old panel's units (the raw values still go in through the harness)
const ROWS = [
  ['conc', 0.7, 2.5], ['Ms', 6, 16], ['muR', 1.6, 4], ['rho', 1140, 1360], ['surfactant', 0, 4], ['sigma', 13, 28],
  ['contactAngle', 45, 90], ['drag', 10, 40], ['nu', 8, 32], ['g', 6, 14], ['rhoCarrier', 950, 1150], ['H0', 80, 125],
  ['timeScale', 0.6, 1.15], ['induced', 0, 2.4], ['magShape', 'rod', 'barH'], ['polarity', 'alike', 'alternate'],
  ['volumePerBlob', 180, 280], ['hopTime', 0.34, 0.9], ['span', 1, 4], ['maxClaim', 2, 9], ['fallFrom', 0, 1.5],
  ['launchGap', 0, 1.5], ['slew', 10, 300], ['poolHeight', 6, 12],
];
// what is measured, and the change in it that one would notice (the unit of the change vectors)
const METRICS = { blob: 20, width: 0.8, neck: 0.8, waist: 0.07, height: 0.8, spiky: 0.15, rough: 3, travel: 0.6, calm: 1.5, drops: 1, thin: 1 };
const [cmd = 'report', preset = 'smooth', from = '0', to = '99'] = process.argv.slice(2);
const file = path.join(root, `dev/out/overlap-${preset}.json`);
fs.mkdirSync(path.dirname(file), { recursive: true });
const load = () => { try { return JSON.parse(fs.readFileSync(file)); } catch { return {}; } };

const PROBE = `window.PROBE = async () => {
  const c = await import('/src/config.js'), { NX, NY, DX, COLS, magX, magY } = c;
  const h = await app.solver.readHeight(), v = await __ff.orig.readVolumes(), lit = app.clock.targetCells(), set = new Set(lit);
  const at = (x, y) => { const i = Math.floor(x / DX + NX / 2), j = Math.floor(NY / 2 - y / DX); return i >= 0 && i < NX && j >= 0 && j < NY ? h[j * NX + i] : 0; };
  // wet width through (x, y) along (dx, dy)
  const across = (x, y, dx, dy) => { if (!(at(x, y) > .35)) return 0; let w = DX; for (const s of [1, -1]) for (let r = DX; r < 9 && at(x + s * r * dx, y + s * r * dy) > .35; r += DX) w += DX; return w; };
  const neck = [], wide = [], tall = [], spiky = [];
  for (const i of lit) {
    const x = magX(i % COLS), y = magY((i / COLS) | 0);
    for (const [n, dx, dy] of [[i + 1, 1, 0], [i + COLS, 0, -1]]) if (set.has(n)) {
      const mx = x + dx * c.PITCH / 2, my = y + dy * c.PITCH / 2;
      neck.push(across(mx, my, dy ? 1 : 0, dx ? 1 : 0));
    }
    wide.push(Math.min(across(x, y, 1, 0), across(x, y, 0, 1)));
    let top = 0, sum = 0, n = 0;
    for (let a = -6; a <= 6; a += DX) for (let b = -6; b <= 6; b += DX) { const z = at(x + a, y + b); if (a * a + b * b <= 36 && z > .35) { top = Math.max(top, z); sum += z; n++; } }
    tall.push(top); spiky.push(n ? top / (sum / n) : 0);
  }
  const mean = a => a.reduce((s, x) => s + x, 0) / (a.length || 1);
  return { neck: mean(neck), width: mean(wide), height: mean(tall), spiky: mean(spiky) };
};`;

async function run() {
  const { connect } = await import('../tools/harness/daemon-client.mjs');
  const { serve } = await import('../tools/harness/server.mjs');
  const { openApp } = await import('../tools/harness/app.mjs');
  const cdp = await connect('settings-overlap'), server = await serve(root, path.join(root, 'dev/snapshots'));
  const jobs = [['base', {}], ...ROWS.slice(+from, +to).flatMap(([k, lo, hi]) => [[`${k} lo`, { [k]: lo }], [`${k} hi`, { [k]: hi }]])];
  for (const [label, set] of jobs) {
    if (label === 'base' && load().base) continue;
    let m;
    try {
      const page = await openApp(cdp, server, { set: { preset, tank: 'digit', ...set }, time: '00:01' });
      await page.eval(PROBE);
      await page.eval('__ff.settle({quiet: 2, min: 3, max: 14})');
      const sums = { travel: 0, calm: 0 };
      for (const time of ['00:02', '00:08']) {
        await page.eval(`app.setTime('${time}')`);
        const t = await page.eval(`(async () => {
          let last = null, arrived = 12, calm = 0;
          for (let k = 1; k <= 48; k++) {
            await __ff.run(15);
            const h = await app.solver.readHeight(), v = await __ff.orig.readVolumes(), V = app.clock.options.volumePerBlob;
            if (arrived === 12 && app.clock.targetCells().every(i => v[i] > 0.6 * V)) arrived = k / 4;
            if (last) { let d = 0, n = 0; for (let i = 0; i < h.length; i++) if (h[i] > .35 || last[i] > .35) { d += Math.abs(h[i] - last[i]); n++; } if (d / n > 0.12) calm = k / 4; }
            last = h;
          }
          return { travel: arrived, calm };
        })()`);
        sums.travel += t.travel / 2; sums.calm += t.calm / 2;
      }
      const s = await page.eval('__ff.measure()'), p = await page.eval('PROBE()');
      m = { blob: s.blobMed, ...p, waist: p.neck / p.width || 0, rough: s.roughness, ...sums, drops: s.strays, thin: s.missing.length * 2 + s.thin.length, nan: s.nan, problems: page.problems.length };
      await page.close();
    } catch (e) { m = { error: e.message.split('\n')[0] }; }
    const all = load(); all[label] = m; fs.writeFileSync(file, JSON.stringify(all, null, 1));
    console.log(label.padEnd(18), Object.entries(m).map(([k, v]) => `${k} ${typeof v === 'number' ? +v.toFixed(2) : v}`).join('  '));
  }
  server.close(); cdp.close(); process.exit();
}

function report() {
  const all = load(), keys = Object.keys(METRICS), rows = [];
  for (const [k] of ROWS) {
    const lo = all[`${k} lo`], hi = all[`${k} hi`];
    if (!lo || !hi || lo.error || hi.error) continue;
    const d = keys.map(m => (hi[m] - lo[m]) / METRICS[m]);
    rows.push({ k, d, size: Math.hypot(...d) });
  }
  const cos = (a, b) => a.d.reduce((s, x, i) => s + x * b.d[i], 0) / (a.size * b.size || 1);
  console.log(`base: ${keys.map(m => `${m} ${+all.base[m].toFixed(2)}`).join('  ')}`);
  console.log(`\nsetting         size  ${keys.map(m => m.padStart(6)).join('')}   nearest (cosine of change vectors)`);
  for (const r of [...rows].sort((a, b) => b.size - a.size)) {
    const near = rows.filter(o => o !== r && o.size > 1.5).map(o => [o.k, cos(r, o)]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 3);
    console.log(`${r.k.padEnd(14)}${r.size.toFixed(1).padStart(6)}  ${r.d.map(x => x.toFixed(1).padStart(6)).join('')}   ${near.map(([k, c]) => `${k} ${c.toFixed(2)}`).join(', ')}`);
  }
}
if (cmd === 'run') await run(); else report();
