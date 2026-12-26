// Fast-forward one scenario and print its metrics:  node tools/ff.mjs [--set 'depth=20'] [--change 12:35] [--out f.png]
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { connectCDP, launchChrome } from './harness/cdp.mjs';
import { serve } from './harness/server.mjs';
import { openApp, parseSet } from './harness/app.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const a = process.argv.slice(2), o = k => { const i = a.indexOf('--' + k); return i < 0 ? undefined : a[i + 1]; };
const chrome = launchChrome(), server = await serve(root, path.join(root, 'dev/snapshots'));
let code = 0;
try {
  const cdp = connectCDP(chrome), page = await openApp(cdp, server, { set: parseSet(o('set')) });
  const t0 = Date.now();
  const report = async label => {
    const s = await page.eval('__ff.settle()'), m = await page.eval('__ff.measure()');
    console.log(label, JSON.stringify({ ...s, ...m }));
  };
  await page.eval('__ff.timing = true');
  await report('start');
  if (o('change')) { await page.eval(`app.setTime(${JSON.stringify(o('change'))})`); await report('change'); }
  console.log('GPU ms: step', await page.eval('__ff.stepMs()'), 'render', await page.eval('__ff.renderMs()'));
  console.log(`${await page.eval('__ff.frame / 60')} s simulated in ${(Date.now() - t0) / 1000} s`);
  if (o('out')) fs.writeFileSync(o('out'), Buffer.from((await page.eval('__ff.picture()')).split(',')[1], 'base64'));
  if (page.problems.length) { console.log('problems:', page.problems); code = 1; }
  await page.close();
} catch (e) { console.error(e.message); code = 1; }
server.close(); await chrome.kill(); process.exit(code);
