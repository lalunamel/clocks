#!/usr/bin/env node
// The Rosensweig benchmark (dev/rosensweig.html), through the harness's browser.
//   node dev/rosensweig.mjs 'job=threshold' 'job=curve&induced=1' ...      one page per argument, pauses between them
// Results: dev/out/rosensweig/<args>.json and .png
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { connect } from '../tools/harness/daemon-client.mjs';
import { serve } from '../tools/harness/server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), out = path.join(root, 'dev/out/rosensweig');
fs.mkdirSync(out, { recursive: true });
const server = await serve(root, path.join(root, 'dev/snapshots'));
const jobs = process.argv.slice(2);
for (const [n, args] of (jobs.length ? jobs : ['job=threshold', 'job=curve']).entries()) {
  if (n) await new Promise(r => setTimeout(r, 8000));      // (the GPU is shared)
  const cdp = await connect('rosensweig ' + args);
  const page = await cdp.newPage({ width: 1200, height: 800 });
  try {
    await page.goto(`${server.url}dev/rosensweig.html?depth=20&${args}`);
    await page.until('window.done', 600000);
    const name = args.replace(/[^\w.=-]+/g, '_');
    fs.writeFileSync(path.join(out, name + '.json'), JSON.stringify(await page.eval('window.results'), null, 1));
    console.log(`== ${args}\n` + await page.eval('document.getElementById("o").textContent'));
    const png = await page.eval(`(() => { const all = [...document.querySelectorAll('canvas')]; if (!all.length) return null;
      const c = document.createElement('canvas'); c.width = all.reduce((s, a) => s + a.width + 4, 0); c.height = all[0].height;
      const g = c.getContext('2d'); let x = 0; for (const a of all) { g.drawImage(a, x, 0); x += a.width + 4; } return c.toDataURL('image/png'); })()`);
    if (png) fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(png.split(',')[1], 'base64'));
    for (const p of page.problems ?? []) console.log('console: ' + p);
  } catch (e) { console.log(`== ${args}\nFAILED: ${e.message}`); process.exitCode = 1; }
  await page.close(); cdp.close();
}
server.close();
