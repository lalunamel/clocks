// Is every end of every slider, and every corner of several, still a decent clock? Or, with SURVIVE=1, does the
// simulation at least survive it (the panel's ranges: far out, the digits may fail)?
//   [SURVIVE=1] node dev/settings-ends.mjs preset 'label:set' ['label:set' ...]      (set: 'magnetism=60&speed=150'; '' is the look)
//   TANK=digit (one digit: 1, then 2, then 8; quick) or full (12:34, then 20:08). PICS=dir saves a picture of each.
// A case fails on NaN, a volume drift, a broken surface (grid-scale ripple or fluid to the front glass), a digit cell
// left without fluid (under 40 % of its share), or more than ten thin ones (under 60 %; the looks as they come have up to five, which the controller tops up). `late` (how long after the
// last slug the digits were still filling, at most 12 s) is printed for comparison. One line per case; exit 1 on any.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { connect } from '../tools/harness/daemon-client.mjs';
import { serve } from '../tools/harness/server.mjs';
import { openApp, parseSet } from '../tools/harness/app.mjs';
import { DEPTH_SPEC } from '../src/config.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [preset = 'smooth', ...cases] = process.argv.slice(2);
const tank = process.env.TANK ?? 'digit', pics = process.env.PICS;
const times = tank === 'digit' ? ['00:01', '00:02', '00:08'] : ['12:34', '20:08'];
const cdp = await connect('settings-ends'), server = await serve(root, path.join(root, 'dev/snapshots'));
let failed = 0;
const extra = parseSet(process.env.EXTRA);
const DEPTH = +(extra.depth ?? DEPTH_SPEC.def);

async function survive(name, label, set) {
  const page = await openApp(cdp, server, { set: { preset, ...tank === 'digit' && { tank }, ...extra }, time: '12:34' });
  const vol0 = await page.eval('__ff.orig.stats().then(s => s.volume)');
  await page.eval('__ff.settle({quiet: 2, min: 3, max: 30})');
  await page.eval(`app.setTime('12:35')`);
  await page.eval('__ff.run(60)');
  const values = Object.entries(parseSet(set));
  for (const [k, v] of values) await page.eval(`(async () => { app.settings.set('${k}', ${JSON.stringify(isNaN(+v) ? v : +v)}); await __ff.run(8); })()`);
  if (values.some(([k]) => k === 'poolHeight')) await page.eval(`document.getElementById('refill').click()`);
  await page.eval('__ff.run(360)');
  await page.eval(`app.setTime('20:08')`);
  let rough = 0, nan = false, early = 0;
  const save = async suffix => { if (pics) { fs.mkdirSync(pics, { recursive: true }); fs.writeFileSync(path.join(pics, `${preset}-${label}${suffix}.png`), Buffer.from((await page.eval('__ff.picture()')).split(',')[1], 'base64')); } };
  for (let k = 0; k < 20; k++) {          // 40 s
    if (k === 1) await save('-moving');    // 2 s after the change
    const [r, n] = await page.eval('(async () => { await __ff.run(120); return [await __ff.roughness(), (await __ff.orig.stats()).nan]; })()');
    rough = Math.max(rough, r); nan ||= n;
    if (k === 12) early = await page.eval('app.clock.stats.repairs.total');
  }
  const repairs = await page.eval('app.clock.stats.repairs.total') - early;
  const far = await page.eval('__ff.measure()');
  await save('');
  const farDrift = 100 * (far.volume / vol0 - 1);
  // back to the middle
  // (row by row: a whole reset in a tank of another depth or grid rebuilds it, which reloads the page)
  for (const [k] of values) await page.eval(`app.settings.reset('${k}')`);
  const refilled = values.some(([k]) => k === 'poolHeight');
  if (refilled) await page.eval(`document.getElementById('refill').click()`);
  await page.eval('__ff.run(180)');
  await page.eval(`app.setTime('09:47')`);
  await page.eval('__ff.settle({quiet: 4, min: 20, max: 60})');
  let back = await page.eval('__ff.measure()'), second = '';
  // (bar poles, after a blank display, can leave a lone cell empty until the change after)
  if (back.missing.length) {
    second = ` (${back.missing.join(' ')} filled only at the next change)`;
    await page.eval(`app.setTime('10:08')`);
    await page.eval('__ff.settle({quiet: 4, min: 20, max: 60})');
    back = await page.eval('__ff.measure()');
    if (back.missing.length) second = '';
  }
  const bad = [];
  if (nan || far.nan || back.nan) bad.push('NaN');
  // (a refill starts a new volume)
  if (!refilled && (Math.abs(farDrift) > 0.5 || Math.abs(back.volume / vol0 - 1) > 0.005)) bad.push('drift ' + farDrift.toFixed(2));
  // (grid-scale noise shows from about 50 um, a few cells' crumbs as fluid heaped far past the front glass)
  if (Math.max(rough, far.roughness, back.roughness) > 50 || far.maxH > DEPTH + 0.5) bad.push('surface ' + rough.toFixed(0) + ' maxH ' + far.maxH.toFixed(1));
  if (back.missing.length || back.thin.length > 10) bad.push(`no recovery: missing ${back.missing.join(' ')} thin ${back.thin.length}`);
  if (page.problems.length) bad.push('console: ' + page.problems[0].slice(0, 80));
  console.log(`${bad.length ? 'FAIL' : 'ok  '} ${name.padEnd(34)} rough ${rough.toFixed(0)} maxH ${far.maxH.toFixed(1)} missing ${far.missing.length}/${far.lit} thin ${far.thin.length} strays ${far.strays} repairs ${repairs} blob ${Math.round(far.blobMed)}/${Math.round(far.target)} | back: missing ${back.missing.length} thin ${back.thin.length}${second} ${bad.join(', ')}`);
  await page.close();
  return bad.length > 0;
}

for (const c of cases.length ? cases : ['look:']) {
  const [label, set] = c.split(':');
  const name = `${preset} ${label}`;
  try {
    if (process.env.SURVIVE) { failed += await survive(name, label, set); continue; }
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
