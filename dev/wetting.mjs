// The contact line (dev/wetting.html):  node dev/wetting.mjs 'jobs=slide' 'jobs=level&p={"contactM":4e-4}' ...
import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { connect } from '../tools/harness/daemon-client.mjs';
import { serve } from '../tools/harness/server.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = await serve(root, path.join(root, 'dev/snapshots'));
const cdp = await connect('wetting');
for (const args of process.argv.slice(2).length ? process.argv.slice(2) : ['']) {
  const page = await cdp.newPage({ width: 800, height: 600 });
  try {
    await page.goto(`${server.url}dev/wetting.html?${args}`);
    await page.until('window.done', 600000);
    const r = await page.eval('window.results');
    console.log(`== ${args}`);
    for (const q of r.slide ?? []) console.log(`  g ${q.g}: ` + q.rows.map(x => `${x.V}mm3 ${x.speed ?? '-'}mm/s (v ${x.vol}, h ${x.top})`).join(' | ') + ` || film ${q.film} total ${q.total}`);
    for (const [n, s] of Object.entries(r.level ?? {})) console.log(`  ${n}: ` + s.map(x => `${x.t}s bare ${x.bare} n${x.pieces} sd ${x.sd} f${x.film}`).join(' | '));
    for (const p of page.problems ?? []) console.log('console: ' + p);
  } catch (e) { console.log(`== ${args}\nFAILED: ${e.message}`, page.problems); }
  await page.close();
}
cdp.close(); server.close(); process.exit();
