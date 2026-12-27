// The sway after a change. node dev/wobble.mjs [set] [seconds] : forms 11:11 (four "1"s), then follows the sideways position
// of the four bases, the kinetic energy and the coil currents from the moment the slugs are done, first with the controller
// running and then again with the currents frozen (opts: live=0|frozen=0 to leave one out; time=12:34).
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { connect } from '../tools/harness/daemon-client.mjs';
import { serve } from '../tools/harness/server.mjs';
import { openApp, parseSet } from '../tools/harness/app.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const set = parseSet(process.argv[2] ?? ''), seconds = +(process.argv[3] ?? 24);
const TIME = set.time ?? '11:11', only = set.only; delete set.time; delete set.only;
const cdp = await connect('wobble'), server = await serve(root, path.join(root, 'dev/snapshots'));
try {
  for (const frozen of only ? [only === 'frozen'] : [false, true]) {
    const page = await openApp(cdp, server, { set });
    await page.eval('__ff.run(60 * 14)');
    await page.eval(`app.setTime('${TIME}')`);
    await page.eval('__ff.run(30)');
    for (let i = 0; i < 80 && await page.eval('app.clock.state.moving'); i++) await page.eval('__ff.run(15)');
    if (frozen) await page.eval(`(() => { const I = Float32Array.from(app.clock.currents); app.clock.update = () => I; })()`);
    const rows = await page.eval(`(async () => {
      const c = await import('/src/config.js'), { NX, NY, DX, COLS, magX, magY } = c, out = [];
      let last = Float32Array.from(__ff.currents), was = null;
      for (let k = 0; k <= ${seconds} * 10; k++) {
        const h = await app.solver.readHeight(), x = [], y = [];
        for (const col of [1, 5, 11, 15]) {
          let v = 0, mx = 0, my = 0;
          for (let j = 0; j < NY; j++) { const py = (NY / 2 - j - .5) * DX; if (Math.abs(py - magY(5)) > 9) continue;
            for (let i = 0; i < NX; i++) { const px = (i + .5 - NX / 2) * DX; if (px < magX(col) - 9 || px > magX(col + 2) + 9) continue;
              const z = h[j * NX + i]; if (z > .35) { v += z; mx += z * px; my += z * py; } } }
          x.push(v ? mx / v - magX(col + 1) : 0); y.push(v ? my / v - magY(5) : 0);
        }
        // fastest-changing point of the height in 0.1 s: a local oscillation that no average shows
        let move = 0; if (was) for (let q = 0; q < h.length; q++) move = Math.max(move, Math.abs(h[q] - was[q])); was = h;
        const e = await app.solver.energy();
        const I = __ff.currents, dI = Math.max(...I.map((v, i) => Math.abs(v - last[i]))); last = Float32Array.from(I);
        const vols = await __ff.orig.readVolumes(); out.push({ move, t: k / 10, x, y, kin: e.kin, E: e.total, dI, I: [...I].map(v => +v.toFixed(3)), V: [...vols].map(v => Math.round(v)), sum: I.reduce((a, b) => a + b, 0) });
        await __ff.run(6);
      }
      return out;
    })()`);
    const tag = frozen ? 'frozen' : 'live';
    fs.mkdirSync(path.join(root, 'dev/out'), { recursive: true });
    fs.writeFileSync(path.join(root, `dev/out/wobble-${tag}.json`), JSON.stringify(rows));
    console.log(`${tag}: from the last slug. per second: sway = peak-to-peak of the worst base (x, mm), height = same in y, kin uJ (mean), coil current change (max in 0.1 s)`);
    for (let s = 0; s < seconds; s++) {
      const w = rows.slice(s * 10, s * 10 + 11), p2p = key => Math.max(...[0, 1, 2, 3].map(n => Math.max(...w.map(r => r[key][n])) - Math.min(...w.map(r => r[key][n]))));
      console.log(`  ${String(s).padStart(2)}-${s + 1} s  sway ${p2p('x').toFixed(3)}  height ${p2p('y').toFixed(3)}  kin ${(w.reduce((a, r) => a + r.kin, 0) / w.length).toFixed(2)}  fastest point ${Math.max(...w.slice(1).map(r => r.move)).toFixed(3)} mm  dI ${Math.max(...w.map(r => r.dI)).toFixed(3)}`);
    }
    await page.close();
  }
} catch (e) { console.error(e.message); process.exitCode = 1; }
server.close(); cdp.close(); process.exit();
