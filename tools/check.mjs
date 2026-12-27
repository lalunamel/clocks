#!/usr/bin/env node
// The harness:  node tools/check.mjs [quick|full] [--only name,name] [--set 'depth=20&grid=31x15'] [--baseline]
//                                     [--calibrate N] [--fresh] [--no-tests] [--list] [--ui group,group] [--since ref]
// Usage and limits: dev/README.md.
import fs from 'node:fs'; import path from 'node:path'; import { spawn, execFileSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
import { connect } from './harness/daemon-client.mjs';
import { serve } from './harness/server.mjs';
import { openApp, parseSet } from './harness/app.mjs';
import { openSettled, sourceHash, keyFor } from './harness/snapshot.mjs';
import { QUICK, FULL, SOLVER_KNOWN_FAIL } from './harness/scenarios.mjs';
import { METRICS, regressions, broken } from './harness/compare.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = n => argv.includes('--' + n);
const opt = n => { const i = argv.indexOf('--' + n); return i < 0 ? undefined : argv[i + 1]; };
const known = ['baseline', 'calibrate', 'fresh', 'no-tests', 'list', 'only', 'set', 'ui', 'since'];
for (const a of argv) if (a.startsWith('--') && !known.includes(a.slice(2))) { console.error(`unknown option ${a}`); process.exit(2); }
const mode = argv[0] === 'full' ? 'full' : 'quick';
const only = opt('only')?.split(',');
const overrides = parseSet(opt('set'));
const setTag = new URLSearchParams(Object.entries(overrides).sort()).toString();
const calibrate = +(opt('calibrate') ?? 0);

// ---------------------------------------------------------------- which groups of dev/ui-test.js
// quick runs those that the files changed since `--since` (default: where this branch left main, plus what is not committed)
// could break; full always runs all of them; --ui chooses by hand.
const UI_GROUPS = ['freeform', 'mouse', 'settings', 'tank', 'field', 'quality', 'demos'];
const UI_FILES = [          // first match wins; a source file that is not listed runs everything
  [/^(dev\/README|.*\.md$|tools\/baseline)/, []],
  [/^(dev\/ui-test\.js|tools\/harness\/(warp\.js|cdp|daemon|server))/, UI_GROUPS],
  [/^(dev|tools)\//, []],
  [/^(src\/demos\/|demos\.html)/, ['demos']],
  [/^src\/freeform\.js/, ['freeform', 'mouse']],
  [/^src\/(settings|presets)\.js/, ['settings', 'tank', 'field', 'quality']],
  [/^src\/(renderer\.js|render\/)/, ['freeform', 'mouse', 'field', 'quality', 'demos']],
  [/^src\/(clock|slug)\.js/, ['freeform', 'settings', 'tank']],
  [/^src\/(magnets|fluid|styles)\.js/, ['freeform', 'settings', 'demos']],
  [/^(src\/|index\.html)/, UI_GROUPS],
];
function changedFiles(since) {
  const git = (...a) => execFileSync('git', a, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().split('\n').filter(Boolean);
  try {
    const base = since ?? (() => { try { return git('merge-base', 'HEAD', 'main')[0]; } catch { return 'HEAD'; } })();
    return [...new Set([...git('diff', '--name-only', '--no-renames', base), ...git('ls-files', '--others', '--exclude-standard')])];
  } catch (e) { if (since) { console.error(`git does not know ${since}`); process.exit(2); } return null; }     // (no git: all)
}
function uiGroups() {
  const files = changedFiles(opt('since'));
  if (!files) return UI_GROUPS;
  const hit = new Set(files.flatMap(f => UI_FILES.find(([re]) => re.test(f))?.[1] ?? []));
  return UI_GROUPS.filter(g => hit.has(g));
}
const askedUi = opt('ui')?.split(',');
for (const g of askedUi ?? []) if (!UI_GROUPS.includes(g)) { console.error(`no ui group ${g}; groups: ${UI_GROUPS.join(' ')}`); process.exit(2); }
// (--only ui-test without --ui means all of it)
const ui = askedUi ?? (mode === 'full' || only ? UI_GROUPS : uiGroups());

const TESTS = { quick: ['clock-test', ...(ui.length ? ['ui-test'] : [])], full: ['clock-test', 'ui-test', 'solver-test', 'drops-test', 'rosensweig', 'fps'] }[mode];
const table = mode === 'full' || only ? { ...QUICK, ...FULL } : QUICK;
if (flag('list')) { console.log('quick:', Object.keys(QUICK).join(' '), '\nfull: ', Object.keys(FULL).join(' '), '\ntests: clock-test ui-test solver-test drops-test rosensweig fps', '\nui groups:', UI_GROUPS.join(' '), '(quick would run:', ui.join(' ') || 'none', ')'); process.exit(0); }
const wanted = n => !only || only.includes(n);
const scenarios = Object.entries(table).filter(([n]) => wanted(n));
const tests = flag('no-tests') ? [] : only ? ['clock-test', 'ui-test', 'solver-test', 'drops-test', 'rosensweig', 'fps'].filter(wanted) : TESTS;
if (!scenarios.length && !tests.length) { console.error(`nothing is called ${only}; see --list`); process.exit(2); }

const outDir = path.join(root, 'dev/out/check');
fs.mkdirSync(outDir, { recursive: true });
const BASE = path.join(root, 'tools/baseline.json');
const baseline = fs.existsSync(BASE) ? JSON.parse(fs.readFileSync(BASE)) : { readings: {}, tests: {} };
const t0 = Date.now(), secs = since => ((Date.now() - since) / 1000).toFixed(1);
const server = await serve(root, path.join(root, 'dev/snapshots'));

// ---------------------------------------------------------------- scenarios
async function runScenario(cdp, name, fn, jitterSeed) {
  const readings = [], pages = [];
  const t = {
    async open(set) {
      const page = await openApp(cdp, server, { set: { ...set, ...overrides }, jitterSeed });
      pages.push(page); page.vol0 = await page.eval('__ff.orig.stats().then(s => s.volume)');
      await page.eval('__ff.timing = true');
      return page;
    },
    async settled(set, { silent = false, time } = {}) {
      const opts = { set: { ...set, ...overrides }, jitterSeed, ...(time && { time }) };
      const { page, start, cached } = await openSettled(cdp, server, root, opts, { fresh: flag('fresh') });
      if (jitterSeed) jittered.add(path.join(root, 'dev/snapshots', keyFor(root, opts) + '.snap'));
      pages.push(page); page.vol0 = start.vol0;
      await page.eval('__ff.timing = true');
      if (!silent) await record(page, 'start', start, cached);
      return page;
    },
    async change(page, label, time, o = {}) {
      await page.eval(`app.setTime('${time}')`);
      const run = await page.eval(`__ff.settle(${JSON.stringify(o)})`);
      await record(page, label, { ...run, ...await page.eval('__ff.measure()'), stepMs: await page.eval('__ff.stepMs()') });
    },
    async hold(page, label, s) {
      const run = await page.eval(`__ff.settle({min: ${s}, max: ${s}})`);
      await record(page, label, { ...run, settle: null, ...await page.eval('__ff.measure()'), stepMs: await page.eval('__ff.stepMs()') });
    },
  };
  async function record(page, label, m, cached = false) {
    m = { ...m, drift: 100 * (m.volume / page.vol0 - 1), renderMs: null, problems: [...page.problems] };
    page.problems.length = 0;
    const picture = await page.eval('__ff.picture()');
    m.renderMs = await page.eval('__ff.renderMs()');
    readings.push({ id: `${name}/${label}`, m, cached, picture });
  }
  const began = Date.now();
  try { await fn(t); } catch (e) { readings.push({ id: `${name}/error`, error: e.message.split('\n')[0] }); }
  for (const p of pages) await p.close();
  return { readings, seconds: (Date.now() - began) / 1000 };
}

// ---------------------------------------------------------------- the other tests
const node = (args, env) => new Promise(resolve => {
  const c = spawn(process.execPath, args, { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  c.stdout.on('data', d => out += d); c.stderr.on('data', d => out += d);
  c.on('close', code => resolve({ code, out }));
});
async function clockTest() {
  const began = Date.now(), { code, out } = await node(['dev/clock-test.mjs']);
  fs.writeFileSync(path.join(outDir, 'clock-test.txt'), out);
  return { name: 'clock-test', seconds: (Date.now() - began) / 1000, failed: code ? [out.trim().split('\n').find(l => /Error|assert/i.test(l)) ?? 'failed'] : [], notes: [] };
}
async function uiTest() {      // takes the browser for itself, through the same daemon
  const began = Date.now(), { code, out } = await node(['dev/ui-test.js', ...(ui.length < UI_GROUPS.length ? ui : [])]);
  fs.writeFileSync(path.join(outDir, 'ui-test.txt'), out);
  const lines = out.split('\n'), fails = lines.filter(l => l.startsWith('FAIL ') || l === 'TIMEOUT').map(l => l.slice(5, 140) || l);
  const ran = lines.filter(l => /^(ok  |FAIL) /.test(l)).length;
  if (code && !fails.length) fails.push('did not finish: ' + lines.slice(-4).join(' ').slice(0, 200));
  return { name: 'ui-test', seconds: (Date.now() - began) / 1000, failed: fails, notes: [`${ran} checks, groups: ${ui.length < UI_GROUPS.length ? ui.join(' ') : 'all'}`] };
}
async function solverTest(cdp) {
  const began = Date.now(), page = await cdp.newPage();
  const failed = [], notes = [];
  try {
    await page.goto(server.url + 'dev/solver-test.html');
    await page.until('window.done', 600000);
    const r = await page.eval('window.results');
    fs.writeFileSync(path.join(outDir, 'solver-test.txt'), await page.eval('document.getElementById("o").textContent'));
    for (const k of 'abcdefgh') {
      const pass = r[k]?.pass;
      if (SOLVER_KNOWN_FAIL.includes(k)) notes.push(pass ? `(${k}) now PASSES: take it off the known failures` : `(${k}) KNOWN FAILURE, not a pass`);
      else if (!pass) failed.push(`(${k}) fails`);
    }
    if (r.gpuErrors) failed.push(`${r.gpuErrors} GPU errors`);
  } catch (e) { failed.push(e.message.split('\n')[0]); }
  await page.close();
  return { name: 'solver-test', seconds: (Date.now() - began) / 1000, failed, notes };
}
/** free drops (src/drops.js, dev/drops-test.html): a planted sliver rounds, slides into the pool, volume kept */
async function dropsTest(cdp) {
  const began = Date.now(), failed = [], notes = [];
  const page = await cdp.newPage({ width: 600, height: 400 });
  try {
    await page.goto(server.url + 'dev/drops-test.html');
    await page.until('window.done', 120000);
    failed.push(...await page.eval('window.results.fails'));
    failed.push(...page.problems.filter(p => !p.includes('404')));
  } catch (e) { failed.push(e.message); }
  await page.close();
  return { name: 'drops-test', seconds: (Date.now() - began) / 1000, failed, notes };
}
/** the solver against a published Rosensweig experiment (dev/rosensweig.html): threshold, height, volume */
async function rosensweigTest(cdp) {
  const began = Date.now(), page = await cdp.newPage(), failed = [], notes = [];
  let values = {};
  try {
    await page.goto(server.url + 'dev/rosensweig.html?depth=20&job=check');
    await page.until('window.done', 600000);
    const r = await page.eval('window.results');
    values = { Bc: r.Bc, amp176: r.at17_6?.amp ?? r['at17.6'].amp, amp18: r.at18.amp };
    const was = baseline.tests.rosensweig;
    if (!(Math.abs(r.Bc / r.theory.effective.Bc - 1) < 0.01)) failed.push(`critical field ${r.Bc.toFixed(3)} mT, over 1 % from linear theory`);
    for (const [name, v] of Object.entries({ 'amp176': values.amp176, 'amp18': values.amp18 })) {
      if (!(v > 1 && v < 8)) failed.push(`no steady peaks: ${name} ${v?.toFixed(2)} mm`);
      else if (was?.[name] && Math.abs(v / was[name] - 1) > 0.15) failed.push(`${name} ${v.toFixed(2)} mm, over 15 % from the baseline ${was[name].toFixed(2)}`);
    }
    if (!(Math.abs(r.drift) < 0.01) || r.gpuErrors) failed.push(`volume drift ${r.drift} %, ${r.gpuErrors} GPU errors`);
    notes.push(`Bc ${r.Bc.toFixed(3)} mT (theory ${r.theory.effective.Bc.toFixed(3)}, experiment 16.747); amplitude ${values.amp176.toFixed(2)} mm at 17.6 mT, ${values.amp18.toFixed(2)} at 18`);
  } catch (e) { failed.push(e.message.split('\n')[0]); }
  await page.close();
  return { name: 'rosensweig', seconds: (Date.now() - began) / 1000, failed, notes, values };
}

/** real time, the app as it is: frames stepped per second while the digits form and while they stand */
async function fpsTest(cdp) {
  const began = Date.now(), failed = [], notes = [], values = {};
  for (const [w, h] of [[1440, 900], [2048, 1536]]) {
    const page = await cdp.newPage({ width: w, height: h });
    await page.goto(server.url + '?time=12:34');
    await page.until('window.app && app.ready');
    const r = await page.eval(`(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      let n = 0; const step = app.solver.step.bind(app.solver); app.solver.step = (...a) => { n++; return step(...a); };
      const rate = async s => { const a = n, t = performance.now(); await sleep(s * 1000); return (n - a) * 1000 / (performance.now() - t); };
      await sleep(2000);
      const forming = await rate(10); await sleep(4000);
      const standing = await rate(5);
      return { forming, standing, level: app.quality.level };
    })()`);
    await page.close();
    const size = `${w}x${h}`, was = baseline.tests.fps?.[size];
    values[size] = r;
    notes.push(`${size}: ${r.forming.toFixed(1)} fps forming, ${r.standing.toFixed(1)} standing, quality level ${r.level}`);
    if (was && (r.forming < was.forming - 4 || r.standing < was.standing - 4 || r.level > was.level + 1)) failed.push(`${size} slower than the baseline (${was.forming.toFixed(1)}/${was.standing.toFixed(1)} fps, level ${was.level})`);
    if (!was && (r.forming < 55 || r.standing < 55)) failed.push(`${size} under 55 fps`);
  }
  return { name: 'fps', seconds: (Date.now() - began) / 1000, failed, notes, values };
}

// ---------------------------------------------------------------- run
const readings = [], testResults = [], times = [];
const passes = calibrate ? [0, ...Array.from({ length: calibrate }, (_, i) => i + 1)] : [0];
const retried = [];
const LOST = /stopped its frame loop|browser connection closed|device|did not start|timeout waiting|Target closed|Session with given id/i;
const samples = {}, jittered = new Set();        // reading id -> the metrics of each jittered run
const nodeTests = tests.includes('clock-test') ? clockTest() : null;      // alongside the GPU jobs
if (scenarios.length) {
  let cdp = await connect(`check ${mode}`);
  for (const seed of passes) {
    for (const [name, fn] of scenarios) {
      let r = await runScenario(cdp, name, fn, seed || undefined);
      if (r.readings.some(x => x.error && LOST.test(x.error))) {
        console.log(`${name}: ${r.readings.find(x => x.error).error}; restarting the browser and trying once more`);
        cdp.close({ discard: true }); cdp = await connect(`check ${mode}`);
        r = await runScenario(cdp, name, fn, seed || undefined);
        retried.push(name);
      }
      for (const x of r.readings) if (x.m) (samples[x.id] ??= []).push(x.m);
      if (!seed) { readings.push(...r.readings); times.push([name, r.seconds]); }
      console.log(`${calibrate ? `[jitter ${seed}] ` : ''}${name}: ${r.seconds.toFixed(1)} s${r.readings.some(x => x.error) ? '  ERROR ' + r.readings.find(x => x.error).error : ''}`);
    }
  }
  cdp.close();
  for (const f of jittered) fs.rmSync(f, { force: true });      // calibration's own snapshots are of no further use
}
if (nodeTests) testResults.push(await nodeTests);
if (tests.includes('ui-test')) { console.log('ui-test ...'); testResults.push(await uiTest()); }
if (['solver-test', 'drops-test', 'rosensweig', 'fps'].some(t => tests.includes(t))) {
  const cdp = await connect(`check ${mode} tests`);
  if (tests.includes('solver-test')) { console.log('solver-test ...'); testResults.push(await solverTest(cdp)); }
  if (tests.includes('drops-test')) { console.log('drops-test ...'); testResults.push(await dropsTest(cdp)); }
  if (tests.includes('rosensweig')) { console.log('rosensweig ...'); testResults.push(await rosensweigTest(cdp)); }
  // (last, with everything else finished)
  if (tests.includes('fps')) { console.log('frame rate ...'); testResults.push(await fpsTest(cdp)); }
  cdp.close();
}

// ---------------------------------------------------------------- report
const lines = [`check ${mode}${only ? ' --only ' + only : ''}${setTag ? ` --set '${setTag}'` : ''}  (source ${sourceHash(root).slice(0, 8)}, ${secs(t0)} s)`, ''];
let failures = 0, compared = 0, unbased = 0;
const key = id => setTag ? `${id} [${setTag}]` : id;
const n = (v, d = 0) => v == null ? '-' : v.toFixed(d);
lines.push('reading                        miss thin stray  blob min/med/max (target)  drift%  rough um (moving)  settle s  GPU ms step/render');
for (const r of readings) {
  if (r.error) { failures++; r.verdict = 'FAIL'; r.why = [r.error]; lines.push(`FAIL ${r.id}: ${r.error}`); continue; }
  const m = r.m, base = baseline.readings[key(r.id)];
  const why = broken(m);
  if (base) { compared++; why.push(...regressions(m, base)); } else unbased++;
  r.why = why; r.verdict = why.length ? 'FAIL' : base ? 'ok' : 'new';
  if (why.length) failures++;
  lines.push(`${r.id.padEnd(30)} ${String(m.missing.length).padStart(4)} ${String(m.thin.length).padStart(4)} ${String(m.strays).padStart(5)}  ${`${n(m.blobMin)}/${n(m.blobMed)}/${n(m.blobMax)} (${n(m.target)})`.padEnd(26)} ${n(m.drift, 3).padStart(6)}  ${`${n(m.roughness, 1)} (${n(m.roughMoving, 1)})`.padEnd(17)}  ${`${n(m.settle, 1)}${m.settled ? '' : m.settle == null ? '' : ' still moving'}`.padEnd(8)}  ${n(m.stepMs, 1)}/${n(m.renderMs, 1)}${r.cached ? '  [start: from the snapshot\u2019s own run]' : ''}`);
  if (m.missing.length || m.thin.length) lines.push(`${' '.repeat(31)}${m.missing.length ? 'missing (row.col): ' + m.missing.join(' ') : ''}${m.thin.length ? '  thin: ' + m.thin.join(' ') : ''}`);
}
for (const t of testResults) {
  const was = baseline.tests[t.name]?.failed ?? [];
  const id = f => f.replace(/[0-9]+(\.[0-9]+)?/g, '#').slice(0, 50);        // (the same check, whatever numbers it printed)
  const fresh = t.failed.filter(f => !was.some(w => id(w) === id(f))), old = t.failed.filter(f => !fresh.includes(f));
  if (fresh.length) failures++;
  lines.push('', `${fresh.length ? 'FAIL' : old.length ? 'KNOWN' : 'ok'} ${t.name} (${t.seconds.toFixed(0)} s)`, ...fresh.map(f => `  FAIL ${f}`), ...old.map(f => `  known failure (in the baseline): ${f}`), ...t.notes.map(x => `  ${x}`));
}
const bad = readings.filter(r => r.why?.length);
if (bad.length) lines.push('', 'regressions and failures:', ...bad.flatMap(r => r.why.map(w => `  ${r.id}: ${w}`)));
if (retried.length) lines.push('', `browser restarted during: ${retried.join(' ')} (a lost GPU, not a result of the build unless it repeats)`);
lines.push('', failures ? `FAILED (${failures})` : 'PASSED', `${compared} readings compared with the baseline, ${unbased} without one (only NaN, drift and console checked)`,
  `scenario seconds: ${times.map(([a, b]) => `${a} ${b.toFixed(1)}`).join(', ')}`);
const text = lines.join('\n') + '\n';
fs.writeFileSync(path.join(outDir, 'summary.txt'), text);
fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ mode, set: setTag, readings: readings.map(({ picture, ...r }) => r), tests: testResults }, null, 1));
console.log('\n' + text);

const shots = readings.filter(r => r.picture);
if (shots.length) {
  const cdp = await connect('check sheet'), page = await cdp.newPage();
  const cells = shots.map(r => ({ src: r.picture, title: `${r.verdict === 'FAIL' ? 'FAIL ' : ''}${r.id}`, fail: r.verdict === 'FAIL',
    sub: r.why.length ? r.why.join('; ').slice(0, 110) : `missing ${r.m.missing.length}, thin ${r.m.thin.length}, strays ${r.m.strays}, blob ${n(r.m.blobMed)}, rough ${n(r.m.roughness)} um` }));
  const png = await page.eval(`(async cells => {
    const cols = Math.min(3, cells.length), W = 640, H = 360, T = 44, cv = document.createElement('canvas');
    cv.width = cols * W; cv.height = Math.ceil(cells.length / cols) * (H + T);
    const g = cv.getContext('2d'); g.fillStyle = '#111'; g.fillRect(0, 0, cv.width, cv.height);
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i], x = i % cols * W, y = Math.floor(i / cols) * (H + T), img = new Image();
      img.src = c.src; await img.decode();
      g.drawImage(img, x, y + T, W - 2, H - 2);
      g.fillStyle = c.fail ? '#ff6b5e' : '#fff'; g.font = 'bold 17px sans-serif'; g.fillText(c.title, x + 8, y + 19);
      g.fillStyle = '#bbb'; g.font = '13px sans-serif'; g.fillText(c.sub, x + 8, y + 37);
    }
    return cv.toDataURL('image/png');
  })(${JSON.stringify(cells)})`);
  fs.writeFileSync(path.join(outDir, 'sheet.png'), Buffer.from(png.split(',')[1], 'base64'));
  cdp.close();
  console.log(`contact sheet: ${path.join(outDir, 'sheet.png')}\nsummary: ${path.join(outDir, 'summary.txt')}`);
}

if (flag('baseline') || calibrate) {
  for (const r of readings) {
    if (!r.m) continue;
    const k = key(r.id), m = { ...r.m, problems: [] };
    const tol = calibrate ? {} : baseline.readings[k]?.tol;
    if (calibrate) for (const [name, [value]] of Object.entries(METRICS)) {
      const xs = (samples[r.id] ?? []).map(value).filter(v => v != null);
      if (xs.length > 1) tol[name] = +(1.5 * Math.max(...xs.map(x => Math.abs(x - value(r.m))))).toFixed(3);
    }
    const spread = calibrate ? Object.fromEntries(Object.entries(METRICS).map(([name, [value]]) => {
      const xs = samples[r.id].map(value).filter(v => v != null);
      return [name, xs.length ? [+Math.min(...xs).toFixed(2), +Math.max(...xs).toFixed(2)] : null];
    })) : baseline.readings[k]?.spread;
    baseline.readings[k] = { m, tol, spread };
  }
  for (const t of testResults) baseline.tests[t.name] = t.values ? { failed: t.failed, ...t.values } : { failed: t.failed };
  fs.writeFileSync(BASE, JSON.stringify(baseline, null, 1) + '\n');
  console.log(`baseline written: ${BASE}`);
}
server.close();
process.exit(failures && !flag('baseline') ? 1 : 0);
