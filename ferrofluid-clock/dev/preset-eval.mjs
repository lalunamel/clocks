// How a set of settings does over many changes, full tank:
//   node dev/preset-eval.mjs name 'conc=1&span=3' [times] [motion]
//   times: comma separated (default 11:11,12:34,20:08,23:45,10:17,07:52); motion: a time whose change is filmed every 0.25 s
// Per change, from the last slug on: the second from which sway (peak to peak, sideways, of the fluid at the bottom of
// each digit) stays under 0.1 mm and coil currents under 0.02 per 0.1 s; then missing / thin cells, blob volumes, fluid left
// where nothing is lit, and the colon's two dots. Pictures: dev/out/pe-<name>-<HHMM>.png and -m00.png on. One JSON line per change, then a summary.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { connect } from '../tools/harness/daemon-client.mjs';
import { serve } from '../tools/harness/server.mjs';
import { openApp, parseSet } from '../tools/harness/app.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [name = 'default', setStr = '', timeStr = '', motion = ''] = process.argv.slice(2);
const times = (timeStr || '11:11,12:34,20:08,23:45,10:17,07:52').split(',');
const out = path.join(root, 'dev/out'); fs.mkdirSync(out, { recursive: true });
const cdp = await connect('preset-eval ' + name), server = await serve(root, path.join(root, 'dev/snapshots'));
try {
  const page = await openApp(cdp, server, { set: parseSet(setStr), time: '09:45' });
  const png = async file => fs.writeFileSync(path.join(out, file), Buffer.from((await page.eval('__ff.picture()')).split(',')[1], 'base64'));
  await page.eval('__ff.timing = true');
  await page.eval('__ff.settle({min: 3, max: 30})');
  const rows = [];
  for (const time of times) {
    await page.eval(`app.setTime('${time}')`);
    let grain = 0;         // the worst grid-scale ripple while the fluid travels, um
    if (time === motion) for (let i = 0; i < 40; i++) { await page.eval('__ff.run(15)'); await png(`pe-${name}-m${String(i).padStart(2, '0')}.png`); }
    await page.eval('__ff.run(30)');
    for (let i = 0; i < 100 && await page.eval('app.clock.state.moving'); i++) { await page.eval('__ff.run(12)'); grain = Math.max(grain, await page.eval('__ff.roughness()')); }
    const r = await page.eval(`(async () => {
      const c = await import('/src/config.js'), { NX, NY, DX, COLS, magX, magY } = c, s = [];
      let last = Float32Array.from(__ff.currents);
      for (let k = 0; k <= 80; k++) {
        const h = await app.solver.readHeight(), x = [];
        for (const col of [1, 5, 11, 15]) {
          let v = 0, mx = 0;
          for (let j = 0; j < NY; j++) { const py = (NY / 2 - j - .5) * DX; if (Math.abs(py - magY(5)) > 9) continue;
            for (let i = 0; i < NX; i++) { const px = (i + .5 - NX / 2) * DX; if (px < magX(col) - 9 || px > magX(col + 2) + 9) continue;
              const z = h[j * NX + i]; if (z > .35) { v += z; mx += z * px; } } }
          x.push(v > 200 ? mx / v : 0);
        }
        const e = await app.solver.energy();
        const I = __ff.currents, dI = Math.max(...I.map((v, i) => Math.abs(v - last[i]))); last = Float32Array.from(I);
        s.push({ x, kin: e.kin, dI, moving: app.clock.state.moving, rep: { ...app.clock.stats.repairs } });
        await __ff.run(6);
      }
      const v = await __ff.orig.readVolumes(), m = await __ff.measure(), roughness = m.roughness;
      // fluid left standing where nothing is lit: cells above the pool rows that are neither lit nor beside a lit one
      const lit = new Set(app.clock.targetCells()); let rem = 0;
      for (let i = 0; i < 6 * COLS; i++) if (!lit.has(i) && ![i - 1, i + 1, i - COLS, i + COLS].some(n => lit.has(n)) && v[i] > 12) rem += v[i];
      return { s, m, rem, colon: [v[2 * COLS + 9], v[4 * COLS + 9]], dur: app.clock.stats.duration };
    })()`);
    const s = r.s, win = k => s.slice(k, k + 11);
    const sway = k => Math.max(...[0, 1, 2, 3].map(n => Math.max(...win(k).map(q => q.x[n])) - Math.min(...win(k).map(q => q.x[n]))));
    const quiet = k => sway(k) < 0.1 && Math.max(...win(k).map(q => q.dI)) < 0.02;
    let calm = null;
    for (let k = 70; k >= 0 && quiet(k); k -= 1) calm = k / 10;
    const m = r.m;
    // what kept it from being calm: the last second a coil changed, the last the fluid swayed, the repairs after the slugs
    const lastDI = (s.reduce((a, q, k) => q.dI >= 0.02 ? k : a, -1)) / 10, lastSway = (s.reduce((a, q, k) => k <= 70 && sway(k) >= 0.1 ? k : a, -1)) / 10;
    const repairs = Object.fromEntries(Object.entries(s.at(-1).rep).map(([k, v]) => [k, v - s[0].rep[k]]).filter(([, v]) => v));
    const row = { time, calm, lastDI, lastSway, repairs, sway: [0, 1, 2, 3, 5, 7].map(t => +sway(t * 10).toFixed(2)), kin: [0, 1, 2, 3, 5].map(t => +s[t * 10].kin.toFixed(2)),
      miss: m.missing.length, thin: m.thin.length, rem: Math.round(r.rem), strays: m.strays, grain: Math.round(grain), min: Math.round(m.blobMin), med: Math.round(m.blobMed), max: Math.round(m.blobMax),
      colon: r.colon.map(Math.round), rough: +m.roughness.toFixed(1), maxH: +m.maxH.toFixed(1), dur: +r.dur.toFixed(1), nan: m.nan };
    rows.push(row);
    console.log(JSON.stringify(row));
    await png(`pe-${name}-${time.replace(':', '')}.png`);
  }
  const n = rows.length, sum = k => rows.reduce((a, r) => a + r[k], 0), med = a => [...a].sort((x, y) => x - y)[a.length >> 1];
  console.log(`SUMMARY ${name}: calm<=3s ${rows.filter(r => r.calm !== null && r.calm <= 3).length}/${n} miss ${sum('miss')} thin ${sum('thin')} remnant ${sum('rem')} mm3 min ${Math.min(...rows.map(r => r.min))} med ${med(rows.map(r => r.med))} max ${Math.max(...rows.map(r => r.max))} colonTopMax ${Math.max(...rows.map(r => r.colon[0]))} rough ${med(rows.map(r => r.rough))} grain ${med(rows.map(r => r.grain))}/${Math.max(...rows.map(r => r.grain))} strays ${sum('strays')} step ${(await page.eval('__ff.stepMs()'))}`);
  if (page.problems.length) console.log('problems:', page.problems);
  await page.close();
} catch (e) { console.error(e.message); process.exitCode = 1; }
server.close(); cdp.close(); process.exit();
