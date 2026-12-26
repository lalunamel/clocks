// Settled states of the app, saved once per build, style and settings (dev/snapshots, not in git).
// The key is a hash of everything that could change what the fluid or the controller does, so a stale one is never found.
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { openApp, split } from './app.mjs';
import { CHROME } from './cdp.mjs';

// left out: what only draws (and the demos page, which the app does not load)
const DRAWING_ONLY = /^src\/(renderer\.js|render\/|demos\/|ui\.css)/;
const KEEP = 24;      // snapshots kept (about 25 MB each)

let chrome = null;
const chromeVersion = () => chrome ??= (() => { try { return execFileSync(CHROME, ['--version']).toString().trim(); } catch { return 'unknown'; } })();

function files(dir, root, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) files(p, root, out); else out.push(path.relative(root, p));
  }
  return out;
}
export function sourceHash(root) {
  const h = crypto.createHash('sha256');
  const list = [...files(path.join(root, 'src'), root).filter(f => !DRAWING_ONLY.test(f)), 'index.html', 'tools/harness/page.js', 'tools/harness/app.mjs', 'tools/harness/snapshot.mjs'].sort();
  for (const f of list) h.update(f + '\0').update(fs.readFileSync(path.join(root, f))).update('\0');
  return h.update(chromeVersion()).digest('hex');
}
export function keyFor(root, { set = {}, time = '12:34', latency, jitterSeed } = {}) {
  const sorted = o => Object.entries(o).sort();
  const { query, user } = split(set);
  return crypto.createHash('sha256').update(JSON.stringify([sourceHash(root), sorted(query), sorted(user), time, latency ?? null, jitterSeed ?? null])).digest('hex').slice(0, 24);
}

function prune(dir) {
  const all = fs.readdirSync(dir).filter(f => f.endsWith('.snap')).map(f => ({ f: path.join(dir, f), t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
  for (const { f } of all.slice(KEEP)) fs.rmSync(f, { force: true });
}

/**
 * The app with its digits formed and settled: restored from a snapshot, or run from the pool and then saved.
 * Returns {page, start: the metrics of the warm-up run, cached}.
 */
export async function openSettled(cdp, server, root, opts = {}, { fresh = false } = {}) {
  const dir = path.join(root, 'dev/snapshots'), name = keyFor(root, opts) + '.snap', file = path.join(dir, name);
  if (!fresh && fs.existsSync(file)) {
    const page = await openApp(cdp, server, opts);
    try {
      const meta = await page.eval(`__ff.restore('${name}')`);
      if (meta) { fs.utimesSync(file, new Date(), new Date()); return { page, start: meta, cached: true }; }
    } catch (e) { console.error(`snapshot ${name} could not be used (${e.message.split('\n')[0]}): running from the pool`); }
    await page.close();
    fs.rmSync(file, { force: true });
  }
  const page = await openApp(cdp, server, opts);
  try {
    await page.eval('__ff.timing = true');
    const vol0 = await page.eval('__ff.orig.stats().then(s => s.volume)');     // the pool as filled, before the first frame
    const run = await page.eval('__ff.settle({min: 3, max: 30})');
    const start = { vol0, ...run, ...await page.eval('__ff.measure()'), stepMs: await page.eval('__ff.stepMs()') };
    await page.eval(`__ff.save('${name}', ${JSON.stringify(start)})`);
    prune(dir);
    return { page, start, cached: false };
  } catch (e) { await page.close(); throw e; }
}
