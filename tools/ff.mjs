// Fast-forward and print metrics:
//   node tools/ff.mjs [--set 'depth=20'] [--time 12:34] [--change 12:35,12:36] [--out f.png]
//   node tools/ff.mjs --set tank=digit --digits 1,2,8                      (the one-digit tank, dev/README.md)
//   node tools/ff.mjs --set tank=digit --digits 1,2 --sets 'drag=15;drag=25;p.indSat=4;c.settleTime=2'
// --sets runs parameter sets one after another in one page, each from the app's defaults (plus --set) and a refilled tank:
// settings by their keys (in the panel's units), p.name for a solver parameter (src/config.js PARAMS), c.name for a
// controller option. Build options (tank, depth, grid, style) go in --set: they are fixed for the page. --out f.png with
// several sets writes f-1.png, f-2.png, ...
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { connect } from './harness/daemon-client.mjs';
import { serve } from './harness/server.mjs';
import { openApp, parseSet } from './harness/app.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const a = process.argv.slice(2), o = k => { const i = a.indexOf('--' + k); return i < 0 ? undefined : a[i + 1]; };
const digits = o('digits')?.split(',').map(d => `00:0${d}`);
const times = digits ?? [o('time') ?? '12:34', ...(o('change')?.split(',') ?? [])];
const sets = o('sets')?.split(';').map(parseSet);
const cdp = await connect('ff'), server = await serve(root, path.join(root, 'dev/snapshots'));
let code = 0;
try {
  const page = await openApp(cdp, server, { set: parseSet(o('set')), time: times[0] });
  const t0 = Date.now();
  const report = async label => {
    const s = await page.eval('__ff.settle()'), m = await page.eval('__ff.measure()');
    console.log(label, JSON.stringify({ ...s, ...m }));
  };
  if (sets) await page.eval(`(async () => { const P = (await import('/src/config.js')).PARAMS; window.base = { P, clock: null }; })()`);
  await page.eval('__ff.timing = true');
  for (const [n, set] of (sets ?? [null]).entries()) {
    if (set) {
      const name = new URLSearchParams(set).toString();
      // every set starts at the same point of the app's 250 ms readback cycle (the frame a readback arrives on matters)
      await page.eval('(async () => { const n = __ff.record.length; while (__ff.record.length === n) await __ff.run(1); })()');
      console.log(`--- set ${n + 1}: ${name || 'defaults'}`);
      await page.eval(`(() => {
        const set = ${JSON.stringify(set)}, P = base.P;
        // (p.* of the set before goes back first; the settings' reset then puts back every row's own)
        for (const [k, v] of Object.entries(base.was ?? {})) P[k] = v;
        app.settings.reset();
        app.setTime(${JSON.stringify(times[0])});
        for (const [k, v] of Object.entries(set)) {
          if (k.startsWith('p.') || k.startsWith('c.')) continue;
          const want = k === 'magShape' || k === 'polarity' ? v : +v;
          app.settings.set(k, want);
          if (app.settings.get(k) !== want) throw new Error('setting ' + k + '=' + v + ' was not taken: unknown name or out of range');
        }
        base.was = {};
        for (const [k, v] of Object.entries(set)) if (k.startsWith('p.')) {
          const key = k.slice(2);
          if (!(key in P)) throw new Error('no parameter ' + key);
          base.was[key] = P[key]; P[key] = typeof P[key] === 'number' ? +v : v;
        }
        document.getElementById('refill').click();
      })()`);
      // the tank is refilled, the coils stay off for a moment, then a new controller starts
      await page.eval('__ff.run(60)');
      for (const [k, v] of Object.entries(set)) if (k.startsWith('c.')) await page.eval(`app.clock.options[${JSON.stringify(k.slice(2))}] = ${+v}`);
    }
    await report('start');
    for (const time of times.slice(1)) {
      await page.eval(`app.setTime(${JSON.stringify(time)})`);
      await report(digits ? `digit ${time.at(-1)}` : `change ${time}`);
    }
    if (o('out')) {
      const file = sets ? o('out').replace(/(\.png)?$/, `-${n + 1}.png`) : o('out');
      fs.writeFileSync(file, Buffer.from((await page.eval('__ff.picture()')).split(',')[1], 'base64'));
    }
  }
  console.log('GPU ms: step', await page.eval('__ff.stepMs()'), 'render', await page.eval('__ff.renderMs()'));
  const sim = await page.eval('__ff.frame / 60'), wall = (Date.now() - t0) / 1000;
  console.log(`${sim.toFixed(1)} s simulated in ${wall} s (${(sim / wall).toFixed(2)} per wall second)`);
  if (page.problems.length) { console.log('problems:', page.problems); code = 1; }
  await page.close();
} catch (e) { console.error(e.message); code = 1; }
server.close(); cdp.close(); process.exit(code);
