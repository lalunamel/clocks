// Is every end of every slider, and every corner of several, still a decent clock?
//   node dev/settings-ends.mjs preset 'label:set' ['label:set' ...]      (set: 'magnetism=60&speed=150'; '' is the look)
//   TANK=digit (one digit: 1, then 2, then 8; quick) or full (12:34, then 20:08). PICS=dir saves a picture of each.
// A case fails on NaN, a volume drift, a broken surface (grid-scale ripple or fluid to the front glass), a digit cell
// left without fluid (under 40 % of its share), or more than ten thin ones (under 60 %; the looks as they come have up to five, which the controller tops up). `late` (how long after the
// last slug the digits were still filling, at most 12 s) is printed for comparison. One line per case; exit 1 on any.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { connect } from '../tools/harness/daemon-client.mjs';
import { serve } from '../tools/harness/server.mjs';
import { openApp, parseSet } from '../tools/harness/app.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [preset = 'smooth', ...cases] = process.argv.slice(2);
const tank = process.env.TANK ?? 'digit', pics = process.env.PICS;
const times = tank === 'digit' ? ['00:01', '00:02', '00:08'] : ['12:34', '20:08'];
const cdp = await connect('settings-ends'), server = await serve(root, path.join(root, 'dev/snapshots'));
let failed = 0;
for (const c of cases.length ? cases : ['look:']) {
  const [label, set] = c.split(':');
  const name = `${preset} ${label}`;
  try {
    const page = await openApp(cdp, server, { set: { preset, ...tank === 'digit' && { tank }, ...parseSet(set) }, time: times[0] });
    const vol0 = await page.eval('__ff.orig.stats().then(s => s.volume)');
    await page.eval('__ff.settle({quiet: 2, min: 3, max: 30})');
    let m, late = 0;
    for (const time of times.slice(1)) {
      await page.eval(`app.setTime('${time}')`);
      // from the change: until the controller is done, then until every lit cell holds 60 % of its share
      const t = await page.eval(`(async () => {
        await __ff.run(30);
        let k = 0; for (; k < 160 && app.clock.state.moving; k++) await __ff.run(15);
        const done = k / 4;
        const full = async () => { const v = await __ff.orig.readVolumes(), V = app.clock.options.volumePerBlob; return app.clock.targetCells().every(i => v[i] > 0.6 * V); };
        let extra = 0; while (extra < 48 && !await full()) { await __ff.run(15); extra++; }
        await __ff.run(180);
        return { done, extra: extra / 4 };
      })()`);
      late = Math.max(late, t.extra);
      m = await page.eval('__ff.measure()');
      m.done = t.done;
    }
    const drift = 100 * (m.volume / vol0 - 1), bad = [];
    if (m.nan) bad.push('NaN');
    if (Math.abs(drift) > 0.5) bad.push('drift');
    if (m.roughness > 150 || m.maxH > 9.5) bad.push('surface');
    if (m.missing.length) bad.push('missing ' + m.missing.join(' '));
    if (m.thin.length > 10) bad.push('thin ' + m.thin.length);
    if (page.problems.length) bad.push('console: ' + page.problems[0].slice(0, 80));
    if (pics) { fs.mkdirSync(pics, { recursive: true }); fs.writeFileSync(path.join(pics, `${preset}-${label}.png`), Buffer.from((await page.eval('__ff.picture()')).split(',')[1], 'base64')); }
    failed += bad.length > 0;
    console.log(`${bad.length ? 'FAIL' : 'ok  '} ${name.padEnd(34)} late ${late}s thin ${m.thin.length} blob ${Math.round(m.blobMin)}/${Math.round(m.blobMed)}/${Math.round(m.blobMax)} rough ${m.roughness.toFixed(1)} maxH ${m.maxH.toFixed(1)} changes ${m.done}s ${bad.join(', ')}`);
    await page.close();
  } catch (e) { failed++; console.log(`FAIL ${name} ${e.message.split('\n')[0]}`); }
}
server.close(); cdp.close(); process.exit(failed ? 1 : 0);
