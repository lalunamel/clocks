// Remnants: fluid left standing where no coil is lit. node dev/remnants.mjs 'name' 'set' [changes] [seconds per change]
//   set: as for tools/check.mjs --set, plus shapes=barH,barV (switch the magnet shape live, one per change) and off=1
//   (at the first remnant, switch every coil off and follow it down).
// A remnant is a body of fluid, not the pool, over 3 mm^3, with no wanted cell near and no lit coil under it, that has not
// moved 2 mm in the last second. Its age is how long it has stood there, across changes.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { connect } from '../tools/harness/daemon-client.mjs';
import { serve } from '../tools/harness/server.mjs';
import { openApp, parseSet } from '../tools/harness/app.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [name = 'default', setStr = '', changes = '10', per = '18'] = process.argv.slice(2);
const set = parseSet(setStr), shapes = set.shapes?.split(','), off = set.off === '1';
delete set.shapes; delete set.off;
const TIMES = ['12:35', '12:47', '20:08', '11:11', '13:58', '10:41', '21:13', '08:06', '17:29', '14:10', '11:12', '19:51', '23:40', '01:17', '15:16', '00:00', '09:41', '12:12', '16:55', '22:31'];

const TRACK = `window.RM = (() => {
  let live = [], t = 0; const done = [];
  async function sample() {
    const c = await import('/src/config.js'), { NX, NY, DX, COLS, SCALE, magX, magY } = c;
    const h = await app.solver.readHeight(), seen = new Uint8Array(NX * NY), st = new Int32Array(NX * NY), found = [];
    const lit = app.clock.targetCells(), I = __ff.currents;
    for (let k0 = 0; k0 < NX * NY; k0++) {
      if (seen[k0] || !(h[k0] > 0.35)) continue;
      let v = 0, mx = 0, my = 0, j1 = 0, top = 0, sp = 0, held = false; st[sp++] = k0; seen[k0] = 1;
      while (sp) {
        const k = st[--sp], i = k % NX, j = (k / NX) | 0, z = h[k]; v += z; mx += z * i; my += z * j; j1 = Math.max(j1, j); top = Math.max(top, z);
        const px = (i + 0.5 - NX / 2) * DX, py = (NY / 2 - (j + 0.5)) * DX;
        if (!held) held = lit.some(n => Math.abs(px - magX(n % COLS)) < 6 * SCALE && Math.abs(py - magY((n / COLS) | 0)) < 6 * SCALE);
        for (const m of [k - 1, k + 1, k - NX, k + NX]) if (m >= 0 && m < NX * NY && !seen[m] && h[m] > 0.35) { seen[m] = 1; st[sp++] = m; }
      }
      const x = (mx / v + 0.5 - NX / 2) * DX, y = (NY / 2 - (my / v + 0.5)) * DX, vol = v * DX * DX;
      if (j1 >= NY - 2 || vol < 3) continue;
      if (held) continue;
      let cur = 0; for (let i = 0; i < I.length; i++) if (Math.hypot(x - magX(i % COLS), y - magY((i / COLS) | 0)) < 9 * SCALE) cur = Math.max(cur, I[i]);
      if (cur > 0.3) continue;
      found.push({ x, y, vol, top, row: Math.round((magY(0) - y) / (magY(0) - magY(1))) });
    }
    const next = [];
    for (const f of found) {
      const was = live.find(o => !o.taken && Math.hypot(o.x - f.x, o.y - f.y) < 2);
      if (was) { was.taken = true; next.push({ ...f, since: was.since }); } else next.push({ ...f, since: t });
    }
    for (const o of live) { if (!o.taken && t - 1 - o.since >= 2) done.push({ age: t - 1 - o.since, vol: o.vol, row: o.row, x: o.x, y: o.y, at: o.since }); }
    live = next.map(o => ({ ...o, taken: false }));
    return live.map(o => ({ age: t - o.since, vol: Math.round(o.vol), row: o.row, x: +o.x.toFixed(1), y: +o.y.toFixed(1), top: +o.top.toFixed(1) }));
  }
  return { reset: () => {}, sample: async () => { const r = await sample(); t++; return r; },
    end: () => done.concat(live.map(o => ({ age: t - 1 - o.since, vol: o.vol, row: o.row, x: o.x, y: o.y, at: o.since, still: true })).filter(o => o.age >= 2)) };
})();`;

const cdp = await connect('remnants ' + name), server = await serve(root, path.join(root, 'dev/snapshots'));
try {
  const page = await openApp(cdp, server, { set });
  await page.eval(TRACK);
  await page.eval('__ff.run(60 * 14)');
  let offDone = false;
  for (let k = 0; k < +changes; k++) {
    if (shapes) await page.eval(`app.settings.set('magShape', '${shapes[k % shapes.length]}')`);
    await page.eval(`app.setTime('${TIMES[k % TIMES.length]}')`);
    for (let s = 0; s < +per; s++) {
      await page.eval('__ff.run(60)');
      const live = await page.eval('RM.sample()');
      const old = live.filter(o => o.age >= 4);
      if (off && !offDone && old.length && !(await page.eval('app.clock.state.moving'))) {
        offDone = true;
        console.log('all coils off; standing:', JSON.stringify(old));
        fs.writeFileSync(path.join(root, `dev/out/remnant-${name}.png`), Buffer.from((await page.eval('__ff.picture()')).split(',')[1], 'base64'));
        await page.eval('app.power = 0');
        for (let q = 0; q < 24; q++) { await page.eval('__ff.run(30)'); console.log(` ${(q + 1) / 2} s`, (await page.eval('RM.sample()')).map(o => `${o.x},${o.y} ${o.vol}mm3`).join(' | ') || 'nothing left'); }
        fs.writeFileSync(path.join(root, `dev/out/remnant-${name}-off.png`), Buffer.from((await page.eval('__ff.picture()')).split(',')[1], 'base64'));
        break;
      }
      if (!off && s === +per - 1 && old.length && !fs.existsSync(path.join(root, `dev/out/remnant-${name}.png`)))
        fs.writeFileSync(path.join(root, `dev/out/remnant-${name}.png`), Buffer.from((await page.eval('__ff.picture()')).split(',')[1], 'base64'));
    }
    if (offDone) break;
  }
  if (!off) {
    const all = await page.eval('RM.end()'), long = all.filter(o => o.age >= 4);
    const stats = await page.eval(`(async () => ({ ...await app.clock.stats.repairs, rep: app.clock.stats.repairs, m: await __ff.measure() }))()`);
    console.log(`${name}: ${changes} changes of ${per} s | standing >=4 s: ${long.length} (>=8 s: ${long.filter(o => o.age >= 8).length}, longest ${Math.max(0, ...all.map(o => o.age))} s) | missing ${stats.m.missing.length} thin ${stats.m.thin.length}`);
    for (const o of long) console.log(`   at ${o.at}s row ${o.row} x ${o.x.toFixed(0)} y ${o.y.toFixed(0)} ${o.vol.toFixed(0)} mm3, ${o.age} s${o.still ? ' (still there)' : ''}`);
  }
  if (page.problems.length) console.log('problems:', page.problems);
  await page.close();
} catch (e) { console.error(e.message); process.exitCode = 1; }
server.close(); cdp.close(); process.exit();
