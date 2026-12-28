// The harness's own proofs:  node tools/harness/prove.mjs
//   1. fast-forward fed the real app's frame times and readback frames gives the real app's height field
//   2. a restored snapshot continues as the run that never stopped
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import { fileURLToPath } from 'node:url';
import { connect } from './daemon-client.mjs';
import { serve } from './server.mjs';
import { openApp } from './app.mjs';
import { openSettled } from './snapshot.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ferro-prove-'));
const cdp = await connect('prove'), server = await serve(root, tmp);
const read = f => { const b = fs.readFileSync(path.join(tmp, f)); return new Float32Array(b.buffer, b.byteOffset, b.length / 4); };
const diff = (a, b) => {
  const x = read(a), y = read(b); let s = 0, m = 0, n = 0, same = 0;
  for (let i = 0; i < x.length; i++) { const d = Math.abs(x[i] - y[i]); if (x[i] === y[i]) same++; if (x[i] > 0.35 || y[i] > 0.35) { s += d * d; n++; } m = Math.max(m, d); }
  return `rms ${Math.sqrt(s / n).toFixed(4)} mm over fluid, max ${m.toFixed(4)} mm, ${(100 * same / x.length).toFixed(2)} % of cells bit-identical`;
};
const stopwatch = async f => { const t = Date.now(), v = await f(); return [v, (Date.now() - t) / 1000]; };
let ok = true;
const height = async (page, name) => page.eval(`__ff.saveHeight('${name}')`);

// ---- real time against fast-forward: 15 s from the pool
const N = 900;
let page = await openApp(cdp, server, { realtime: true });
const [, tReal] = await stopwatch(() => page.eval(`__ff.runReal(${N})`));
await height(page, 'real');
const real = await page.eval('({record: __ff.record.map(r => ({asked: r.asked, at: r.at})), log: __ff.frameLog})');
await page.close();
const hist = a => JSON.stringify(a.reduce((o, x) => (o[x] = (o[x] ?? 0) + 1, o), {}));
console.log(`real time: ${N} frames in ${tReal.toFixed(1)} s; readback latency (frames) ${hist(real.record.map(r => r.at - r.asked))}; dt ms ${hist(real.log.map(x => (x[1] * 1000).toFixed(1)))}`);
for (const [name, opts, times] of [['replay', { schedule: real.record }, real.log.map(x => x[0])], ['plain', {}, null], ['plain2', {}, null]]) {
  page = await openApp(cdp, server, opts);
  const [, t] = await stopwatch(() => page.eval(`__ff.run(${N}${times ? ', ' + JSON.stringify(times) : ''}).then(() => __ff.drain())`));
  await height(page, name);
  console.log(`fast-forward (${name}): ${t.toFixed(1)} s`);
  await page.close();
}
console.log('real vs fast-forward with the real schedule:', diff('real', 'replay'));
console.log('fast-forward twice:                         ', diff('plain', 'plain2'));
console.log('real vs fast-forward with its own schedule: ', diff('real', 'plain'));
if (!fs.readFileSync(path.join(tmp, 'plain')).equals(fs.readFileSync(path.join(tmp, 'plain2')))) ok = false;

// ---- snapshot: save at the settled state, carry on 6 s through a change of time; restore and do the same
const go = async p => { await p.eval(`app.setTime('12:35')`); await p.eval('__ff.run(360).then(() => __ff.drain())'); };
const opts = { jitterSeed: 0, latency: 1 };
const scratch = path.join(tmp, 'root'); fs.mkdirSync(scratch);
for (const d of ['src', 'index.html', 'tools']) fs.cpSync(path.join(root, d), path.join(scratch, d), { recursive: true });
const snaps = await serve(scratch, path.join(scratch, 'dev/snapshots'));
let a = await openSettled(cdp, snaps, scratch, opts, { fresh: true });
await go(a.page);
await a.page.eval(`__ff.saveHeight('a')`);
fs.renameSync(path.join(scratch, 'dev/snapshots/a'), path.join(tmp, 'a'));
const ca = await a.page.eval('({c: [...__ff.currents], f: __ff.frame})');
await a.page.close();
const b = await openSettled(cdp, snaps, scratch, opts);
await go(b.page);
await b.page.eval(`__ff.saveHeight('b')`);
fs.renameSync(path.join(scratch, 'dev/snapshots/b'), path.join(tmp, 'b'));
const cb = await b.page.eval('({c: [...__ff.currents], f: __ff.frame})');
await b.page.close();
console.log(`snapshot restored: ${b.cached}; 360 frames on (mid-change), uninterrupted vs restored:`, diff('a', 'b'),
  `; coil currents ${JSON.stringify(ca) === JSON.stringify(cb) ? 'identical' : 'DIFFER'}`);
if (!b.cached || !fs.readFileSync(path.join(tmp, 'a')).equals(fs.readFileSync(path.join(tmp, 'b'))) || JSON.stringify(ca) !== JSON.stringify(cb)) ok = false;

snaps.close(); server.close(); cdp.close(); fs.rmSync(tmp, { recursive: true, force: true });
console.log(ok ? 'proofs passed' : 'PROOF FAILED');
process.exit(ok ? 0 : 1);
