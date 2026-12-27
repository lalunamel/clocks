// Browser checks for freeform mode and the settings panel, with real WebGPU in headless Chrome.
//   node dev/ui-test.js        (in the harness's shared browser, see dev/README.md; screenshots go to dev/out/ui-*.png)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from '../tools/harness/daemon-client.mjs';
import { serve } from '../tools/harness/server.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = await serve(root, path.join(root, 'dev/snapshots')), URL0 = server.url;
const cdp = await connect('ui-test'), page = await cdp.newPage();
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
const problems = [];
function finish() {
  server.close(); cdp.close();
  setTimeout(() => process.exit(failures ? 1 : 0), 100);
}
setTimeout(() => { console.log('TIMEOUT'); failures++; finish(); }, 900000);

page.events.add(m => {
  if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) problems.push(m.params.args.map(a => a.value ?? a.description).join(' '));
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') problems.push(m.params.entry.text);
});
const send = page.send;
const run = async code => {
  const r = await send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true });
  if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description);
  return r.result.result.value;
};
const size = (width, height, mobile = false) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
const shot = async name => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(path.join(root, 'dev/out'), { recursive: true });
  fs.writeFileSync(path.join(root, 'dev/out', name), Buffer.from(r.result.data, 'base64'));
};
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${extra}`); };

// ---- helpers that live in the page
// a raise from the pool takes about 20 s, at startup and after freeform alike: poll until the digits stand
const FORMED = `(async () => { let n = 0, of = 1; for (let k = 0; k < 40 && n < of; k++) { await T.sleep(1000);
  const v = await app.solver.readVolumes(), cells = app.clock.targetCells(); of = cells.length || 1; n = cells.filter(i => v[i] > 70).length; }
  return { formed: n, of, time: app.clock.state.time, stats: await app.solver.stats() }; })()`;
const HELPERS = `
window.T = (() => {
  const canvas = document.getElementById('view'), COLS = 19;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const idx = (r, c) => r * COLS + c;
  const at = (x, y, z = 0) => { const p = app.renderer.project(x, y, z, app.camera), b = canvas.getBoundingClientRect();
    return [b.left + p.x * b.width / canvas.width, b.top + p.y * b.height / canvas.height]; };
  const mag = i => at((i % COLS - 9) * 14, (4 - (i / COLS | 0)) * 14, -3);   // the pole faces
  const ev = (type, [x, y], o = {}) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y,
    pointerId: 1, pointerType: 'mouse', button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1, ...o }));
  const click = (p, o) => { ev('pointerdown', p, o); ev('pointerup', p, o); };
  const drag = (a, b, o) => { ev('pointerdown', a, o); ev('pointermove', b, o); ev('pointerup', b, o); };
  const lit = () => [...app.coils].flatMap((v, i) => v > 0 ? [i] : []);
  return { sleep, idx, at, mag, ev, click, drag, lit, canvas };
})();`;
const open = async (query = '') => {
  await send('Page.navigate', { url: URL0 + query });
  await sleep(400);
  for (let i = 0; i < 150; i++) { if (await run('!!(window.app && app.ready)').catch(() => false)) break; await sleep(100); }
  await run(HELPERS);
};

await size(1280, 720);

// ---------------------------------------------------------------- freeform
await open('?mode=freeform');
await run('T.sleep(1200)');
let r = await run(`({mode: app.mode, xray: app.xray, lit: T.lit().length, label: T.canvas.getAttribute('aria-label'), hint: document.getElementById('hint').textContent,
  clockHidden: getComputedStyle(document.getElementById('live').parentElement).display})`);
check('?mode=freeform starts there', r.mode === 'freeform' && r.lit === 0 && r.xray === 0.6 && r.clockHidden === 'none', JSON.stringify(r));

r = await run(`(async () => { const i = T.idx(3, 5); T.click(T.mag(i)); const on = T.lit(); await T.sleep(300); const cur = app.freeform.currents[i];
  T.click(T.mag(i)); return { on, cur, off: T.lit(), i }; })()`);
check('click toggles on, then off', r.on.length === 1 && r.on[0] === r.i && r.cur === 1 && r.off.length === 0, JSON.stringify(r));

r = await run(`(() => { T.drag(T.mag(T.idx(2, 1)), T.mag(T.idx(2, 17))); return T.lit(); })()`);
check('one fast move across a row lights every magnet in it', r.length === 17 && r.every((v, k) => v === 2 * 19 + 1 + k), `${r.length}/17`);
r = await run(`(() => { T.drag(T.mag(T.idx(2, 4)), T.mag(T.idx(2, 9))); return T.lit(); })()`);
check('a drag starting on a lit magnet switches off', r.length === 11 && !r.includes(2 * 19 + 6), `${r.length} left`);
r = await run(`(() => { T.drag(T.mag(T.idx(1, 0)), T.mag(T.idx(7, 18))); const n = T.lit().length; document.getElementById('allOff').click(); return [n, T.lit().length]; })()`);
check('diagonal drag paints, All off clears', r[0] > 25 && r[1] === 0, JSON.stringify(r));

r = await run(`(() => { const b = document.getElementById('brush'); b.value = 0.5; b.dispatchEvent(new Event('input'));
  T.click(T.mag(T.idx(4, 4))); const v = app.coils[T.idx(4, 4)]; b.value = 1; b.dispatchEvent(new Event('input')); app.freeform.clear(); return v; })()`);
check('brush sets the current of a painted magnet', r === 0.5, String(r));

r = await run(`(async () => {
  const yaw = app.goal.yaw;
  T.drag(T.mag(T.idx(3, 3)), [T.mag(T.idx(3, 3))[0] + 60, T.mag(T.idx(3, 3))[1]], { button: 2, buttons: 2 });
  const right = app.goal.yaw !== yaw; app.goal.yaw = 0;
  T.drag(T.mag(T.idx(3, 3)), [T.mag(T.idx(3, 3))[0] + 60, T.mag(T.idx(3, 3))[1]], { altKey: true });
  const alt = app.goal.yaw !== 0; app.goal.yaw = 0;
  T.drag([20, 60], [120, 90]); const outside = app.goal.yaw !== 0;
  T.canvas.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); const kept = app.goal.yaw !== 0; app.goal.yaw = 0; app.goal.pitch = 0.06;
  const m = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); T.canvas.dispatchEvent(m);
  return { right, alt, outside, kept, menu: m.defaultPrevented, lit: T.lit().length };
})()`);
check('right, Alt and outside drags orbit without painting; dblclick keeps the view', r.right && r.alt && r.outside && r.kept && r.menu && r.lit === 0, JSON.stringify(r));

r = await run(`(async () => {
  await T.sleep(600);
  T.click(T.mag(T.idx(4, 6)));
  const before = T.lit();
  const touch = id => ({ pointerId: id, pointerType: 'touch' });
  T.ev('pointerdown', T.mag(T.idx(4, 3)), touch(11));
  T.ev('pointermove', T.mag(T.idx(4, 9)), touch(11));
  const during = T.lit().length;
  T.ev('pointerdown', T.mag(T.idx(6, 9)), touch(12));
  const after = T.lit();
  T.ev('pointermove', T.mag(T.idx(1, 3)), touch(11));
  T.ev('pointerup', T.mag(T.idx(1, 3)), touch(11)); T.ev('pointerup', T.mag(T.idx(6, 9)), touch(12));
  const end = T.lit(); app.freeform.clear(); app.goal.zoom = 1; app.goal.x = app.goal.y = 0;
  return { before, during, after, end };
})()`);
check('a second finger reverts the stroke', r.during > 5 && `${r.after}` === `${r.before}` && `${r.end}` === `${r.before}`, `during=${r.during} after=${r.after.length}`);

r = await run(`(async () => {
  Object.assign(app.goal, { yaw: 0.6, pitch: 0.35, zoom: 2.2, x: 30, y: 10 });
  await T.sleep(1500);
  const want = [T.idx(3, 9), T.idx(4, 11), T.idx(5, 12), T.idx(2, 10)];
  for (const i of want) T.click(T.mag(i));
  const got = T.lit();
  T.ev('pointermove', T.mag(T.idx(4, 13)), { buttons: 0 });
  await T.sleep(500);
  return { want: want.sort((a, b) => a - b), got, ring: +document.getElementById('ring').dataset.magnet, over: T.idx(4, 13) };
})()`);
check('painting and hover ring with an orbited, zoomed camera', `${r.want}` === `${r.got}` && r.ring === r.over, JSON.stringify(r));
await shot('ui-orbit.png');

r = await run(`(async () => {
  app.freeform.clear();
  Object.assign(app.goal, { yaw: 0, pitch: 0.06, zoom: 1, x: 0, y: 0 });
  document.getElementById('hand').click();
  T.drag(T.mag(T.idx(3, 3)), T.mag(T.idx(3, 8)));
  document.getElementById('hand').click();
  return T.lit().length;
})()`);
check('hand magnet takes priority over painting', r === 0, String(r));

// NaN recovery keeps the lit coils
r = await run(`(async () => {
  for (const c of [3, 4, 5]) T.click(T.mag(T.idx(5, c)));
  app.solver.writeHeight(new Float32Array(640 * 320).fill(NaN));
  await T.sleep(4500);
  const s = await app.solver.stats(); const n = T.lit().length; app.freeform.clear();
  return { nan: s.nan, n };
})()`);
check('NaN reset in freeform keeps the lit coils', r.nan === false && r.n === 3, JSON.stringify(r));
for (let i = problems.length - 1; i >= 0; i--) if (/produced NaN/.test(problems[i])) problems.splice(i, 1);

// ---------------------------------------------------------------- clock <-> freeform
await open('?instant&time=12:34');
await run('T.sleep(2500)');
r = await run(`(async () => {
  const digits = app.clock.targetCells().sort((a, b) => a - b);
  app.setMode('freeform');
  const same = String(T.lit()) === String(digits), xray = app.xray;
  app.setMode('clock'); const restored = app.xray;
  app.setMode('freeform'); const back = String(T.lit()) === String(digits);
  for (let k = 0; k < 31; k++) { app.setMode(k % 2 ? 'freeform' : 'clock'); await T.sleep(30); }
  return { n: digits.length, same, xray, restored, back, mode: app.mode };
})()`);
check('entering freeform keeps the digits lit; X-ray raised and restored; rapid flipping', r.same && r.back && r.xray === 0.6 && r.restored === 0 && r.mode === 'clock', JSON.stringify(r));
await run(`app.setTime('15:07')`);
r = await run(FORMED);
check('freeform -> clock raises the digits again', r.time === '15:07' && r.formed === r.of && !r.stats.nan, `${r.formed}/${r.of}`);
await shot('ui-reformed.png');
r = await run(`(async () => { app.setMode('freeform'); const x = document.getElementById('xray'); x.value = 0.2; x.dispatchEvent(new Event('input')); app.setMode('clock'); return app.xray; })()`);
check('a moved X-ray slider is left alone', r === 0.2, String(r));

// ---------------------------------------------------------------- the mouse and the view
await open('?time=12:34');
r = await run(`(async () => {
  await T.sleep(500);
  const view = () => [app.camera.yaw, app.camera.pitch, app.goal.yaw, app.goal.pitch, app.goal.x, app.goal.y].map(v => +v.toFixed(5)).join();
  const before = view();
  for (const p of [[5, 5], [1270, 700], [640, 100]]) T.ev('pointermove', p, { buttons: 0 });
  await T.sleep(600);
  const still = view() === before;
  // a release that never arrived: the first move with no button held ends the drag
  T.ev('pointerdown', [300, 300]); T.ev('pointermove', [330, 300], { buttons: 0 });
  const yaw = app.goal.yaw; T.ev('pointermove', [500, 320], { buttons: 0 });
  const stuck = yaw !== 0 || app.goal.yaw !== 0;
  return { still, stuck };
})()`);
check('moving the mouse with no button held does not turn the view', r.still && !r.stuck, JSON.stringify(r));
const PAN = `(async () => {
  const out = [];
  for (const [zoom, yaw, pitch] of [[1, 0, 0.06], [3.5, 0, 0.06], [2, 0.6, 0.35]]) {
    document.body.focus(); dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }));
    Object.assign(app.goal, { zoom, yaw, pitch }); await T.sleep(900);
    const from = [500, 320], to = [640, 390];
    const at = app.renderer.pick(from[0] * T.canvas.width / innerWidth, from[1] * T.canvas.height / innerHeight, app.camera, 0);
    const o = { button: 1, buttons: 4 };
    const painted = String(T.lit());
    const down = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: from[0], clientY: from[1], pointerId: 1, pointerType: 'mouse', ...o });
    T.canvas.dispatchEvent(down);
    T.ev('pointermove', to, { buttons: 4 }); await T.sleep(150);
    const now = T.at(at.x, at.y, 0), painting = String(T.lit()) !== painted;
    T.ev('pointerup', to, o);
    out.push({ zoom, off: Math.hypot(now[0] - to[0], now[1] - to[1]), moved: Math.hypot(app.goal.x, app.goal.y), turned: app.goal.yaw !== yaw, prevented: down.defaultPrevented, painting });
  }
  const md = new MouseEvent('mousedown', { button: 1, bubbles: true, cancelable: true }); T.canvas.dispatchEvent(md);
  // far past the edge: the centre stays on the panel; zooming keeps a panned view where it is
  dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true })); await T.sleep(900);
  T.drag([100, 100], [9000, 9000], { button: 1, buttons: 4 });
  const far = [app.goal.x, app.goal.y];
  dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }));
  const reset = [app.goal.x, app.goal.y, app.goal.zoom];
  return { out, auto: md.defaultPrevented, far, reset };
})()`;
const panOk = r => r.out.every(v => v.off < 1.5 && v.moved > 5 && !v.turned && v.prevented && !v.painting) && r.auto
  && Math.abs(r.far[0]) <= 134.5 && Math.abs(r.far[1]) <= 67.3 && `${r.reset}` === '0,0,1';
r = await run(PAN);
check('middle drag pans the clock: the held point follows the pointer; limits; reset', panOk(r), JSON.stringify(r));
await run(`app.setMode('freeform')`);
r = await run(PAN);
check('middle drag pans in freeform, painting nothing', panOk(r), JSON.stringify(r));

// ---------------------------------------------------------------- settings
await open('?instant&time=12:34');
await run('localStorage.clear()');
await open('?instant&time=12:34');
const key = k => `dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true }))`;
r = await run(`(async () => { ${key('p')}; const a = app.settings.open; ${key('Escape')}; const b = app.settings.open; ${key('p')};
  await T.sleep(4500); const idle = document.body.classList.contains('idle'); return { a, b, idle }; })()`);
check('P opens, Esc closes, no auto-hide while open', r.a && !r.b && !r.idle, JSON.stringify(r));
r = await run(`(async () => { await T.sleep(5000); return { fps: app.fps(), q: app.quality }; })()`);
check('frame rate with the panel open', r.fps > 55, `${r.fps.toFixed(1)} fps, quality level ${r.q.level}`);
await shot('ui-settings.png');

r = await run(`(async () => {
  const s = app.settings;
  const input = document.getElementById('set-sigma'); input.value = 17; input.dispatchEvent(new Event('input'));
  s.set('hopTime', 0.7); s.set('rho', 1100); s.set('rhoCarrier', 1350);
  const carrier = s.get('rhoCarrier');
  const changed = document.querySelectorAll('#settings .row.changed').length;
  const lambda = document.getElementById('lambdaC').textContent;
  return { carrier, changed, lambda, hop: app.clock.options.hopTime, stored: localStorage.getItem('ferrofluid.settings.v2') };
})()`);
check('live change, carrier held below the fluid, rows marked', r.carrier === 1070 && r.changed === 4 && r.hop === 0.7, JSON.stringify(r));
await open('?instant&time=12:34');
r = await run(`({ sigma: app.settings.get('sigma'), hop: app.clock.options.hopTime, rho: app.settings.get('rho') })`);
check('settings persist across a reload', r.sigma === 17 && r.hop === 0.7 && r.rho === 1100, JSON.stringify(r));
await open('?instant&time=12:34&p=%7B%22sigma%22%3A0.012%7D&hop=0.6');
r = await run(`(() => { const a = app.settings.get('sigma'), h = app.clock.options.hopTime; app.settings.set('drag', 20);
  return { a, h, stored: JSON.parse(localStorage.getItem('ferrofluid.settings.v2')).user.ferrolic }; })()`);
check('URL overrides win and are not stored', r.a === 12 && r.h === 0.6 && r.stored.sigma === 17 && r.stored.hopTime === 0.7 && r.stored.drag === 20, JSON.stringify(r));
r = await run(`(async () => {
  document.getElementById('settingsBtn').click();
  document.querySelector('output[for="set-drag"]').dispatchEvent(new MouseEvent('dblclick'));
  const one = app.settings.get('drag');
  document.getElementById('defaults').click();
  return { one, sigma: app.settings.get('sigma'), changed: document.querySelectorAll('#settings .row.changed').length, stored: localStorage.getItem('ferrofluid.settings.v2') };
})()`);
check('per-row reset and reset to defaults', r.one === 15 && r.sigma === 19 && r.changed === 0 && r.stored === null, JSON.stringify(r));
for (const bad of ['not json{', 'null', '[1,2]', '{"sigma":1e9,"drag":"x","__proto__":1,"nope":3,"g":null,"H0":-5}']) {
  await run(`localStorage.clear(); localStorage.setItem('ferrofluid.settings.v2', ${JSON.stringify(bad)}); localStorage.setItem('ferrofluid.settings', ${JSON.stringify(bad)})`);
  await open('?instant&time=12:34');
  r = await run(`(async () => { await T.sleep(300); return { ready: app.ready, v: ['sigma', 'drag', 'g', 'H0'].map(k => app.settings.get(k)) }; })()`);
  check(`bad stored data ignored: ${bad.slice(0, 20)}`, r.ready && `${r.v}` === '19,15,9.81,100', JSON.stringify(r));
}
// styles: a choice sets the sliders and the transport, survives a reload, and old saved values go to Spiky
await run(`localStorage.clear(); localStorage.setItem('ferrofluid.settings', '{"sigma":12,"volumePerBlob":200}')`);
await open('?instant&time=12:34');
r = await run(`(async () => { const s = app.settings, a = [s.style, s.get('sigma'), app.clock.options.volumePerBlob];
  document.getElementById('style-spiky').click(); await T.sleep(300);
  const b = [s.style, s.get('sigma'), s.get('Ms'), app.clock.options.volumePerBlob, 'maxClaim' in app.clock.options];
  document.getElementById('defaults').click();
  return { a, b, c: [s.style, s.get('sigma'), app.clock.options.volumePerBlob] }; })()`);
check('style choice sets values and transport; reset goes to the style defaults', `${r.a}` === 'ferrolic,19,230' && `${r.b}` === 'spiky,12,14,200,false' && `${r.c}` === 'spiky,14,180', JSON.stringify(r));
r = await run(FORMED);
check('Spiky raises the digits after a change of style', r.formed >= r.of - 2, `${r.formed}/${r.of}`);
await open('?instant&time=12:34');
r = await run(`app.settings.style`);
check('style persists', r === 'spiky', r);
await run(`(async () => { app.setMode('freeform'); app.settings.setStyle('ferrolic'); await T.sleep(500); app.setMode('clock'); })()`);
r = await run(FORMED);
check('change of style in freeform, then back to the clock', r.formed >= r.of - 2 && !r.stats.nan, `${r.formed}/${r.of}`);
await run('localStorage.clear()');
await open('?instant&time=12:34');

r = await run(`(async () => {
  await T.sleep(1500);
  app.settings.set('poolHeight', 10); document.getElementById('refill').click();
  const off = app.coils.every(v => v === 0);
  return off;
})()`);
const refilled = await run(FORMED);
check('Refill tank (clock) raises the digits again', r && refilled.formed >= refilled.of - 1, `${refilled.formed}/${refilled.of}`);
r = await run(`(async () => { app.setMode('freeform'); const n = T.lit().length; document.getElementById('refill').click(); await T.sleep(300);
  return { n, after: T.lit().length, disabled: document.getElementById('set-hopTime').disabled }; })()`);
check('Refill tank (freeform) keeps the lit coils; clock rows disabled', r.n > 20 && r.after === r.n && r.disabled, JSON.stringify(r));

r = await run(`(async () => { app.setMode('clock'); app.settings.reset(); await T.sleep(9000); app.settings.set('timeScale', app.settings.specs.timeScale.max); await T.sleep(8000);
  const f = app.fps(), q = app.quality.level; app.settings.reset(); return { f, q }; })()`);
check('frame rate at the highest time speed', r.f > 55, `${r.f.toFixed(1)} fps, quality level ${r.q}`);

// ---------------------------------------------------------------- tank build: magnet grid and depth
const tank = () => run(`(async () => { const c = await import('/src/config.js');
  return { grid: c.GRID, depth: c.DEPTH, mode: app.mode, style: app.settings.style, time: app.clock.state.time, open: app.settings.open,
    disabled: document.getElementById('modeClock').disabled, stored: localStorage.getItem('ferrofluid.tank') }; })()`);
const reloaded = async code => {
  await run(`window.stale = true; ${code}`);
  for (let i = 0; i < 150; i++) { await sleep(100); if (await run('!window.stale && !!(window.app && app.ready)').catch(() => false)) break; }
  await run(HELPERS);
};
for (const [grid, cols, rows, pitch] of [['13x6', 13, 6, 20], ['19x9', 19, 9, 14], ['25x12', 25, 12, 10.5], ['31x15', 31, 15, 8.6]]) {
  await run('localStorage.clear(); sessionStorage.clear()');
  await open(`?mode=freeform&grid=${grid}`);
  r = await run(`(async () => {
    const c = await import('/src/config.js');
    const mag = (col, row) => T.at(c.magX(col), c.magY(row), c.POLE_Z);
    await T.sleep(1500);
    T.click(mag(2, 2)); const one = T.lit(); T.click(mag(2, 2));
    T.drag(mag(0, 1), mag(c.COLS - 1, 1)); const row = T.lit();
    await T.sleep(500);
    const s = await app.solver.stats(), cur = app.freeform.currents.length; app.freeform.clear();
    return { one: String(one) === String(2 * c.COLS + 2), row: row.length, ok: row.every((v, k) => v === c.COLS + k), cur, nan: s.nan };
  })()`);
  check(`freeform painting on ${grid}`, r.one && r.row === cols && r.ok && r.cur === cols * rows && !r.nan, JSON.stringify(r));
}
await run('localStorage.clear(); sessionStorage.clear()');
await open('?instant&time=12:34');
await run(`app.settings.toggle(true); app.setTime('09:41')`);
await reloaded(`document.getElementById('grid-25x12').click()`);
r = await tank();
check('choosing a grid rebuilds the tank and keeps mode, time and panel', r.grid === '25x12' && r.mode === 'clock' && r.time === '09:41' && r.open, JSON.stringify(r));
r = await run(FORMED);
check('25x12 raises the digits', r.formed >= r.of - 2 && !r.stats.nan, `${r.formed}/${r.of}`);
r = await run(`({ spiky: document.getElementById('style-spiky').disabled, out: document.querySelector('output[for="set-volumePerBlob"]').textContent })`);
check('finer grid: Spiky off, fluid per magnet shown for this grid', r.spiky && r.out === '162 mm³', JSON.stringify(r));
await reloaded(`document.getElementById('grid-13x6').click()`);
r = await tank();
check('13x6 has no clock: freeform, Clock disabled', r.grid === '13x6' && r.mode === 'freeform' && r.disabled, JSON.stringify(r));
r = await run(`(() => { dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true })); app.setMode('clock'); return app.mode; })()`);
check('13x6: no way into clock mode', r === 'freeform', r);
await shot('ui-13x6.png');
await reloaded(`document.getElementById('grid-19x9').click()`);
r = await tank();
check('back on 19x9 the clock returns; nothing stored', r.grid === '19x9' && r.mode === 'clock' && r.time === '09:41' && r.stored === null, JSON.stringify(r));
await reloaded(`(() => { const d = document.getElementById('set-depth'); d.value = 6; d.dispatchEvent(new Event('input')); d.dispatchEvent(new Event('change')); })()`);
r = await tank();
check('depth slider rebuilds at that depth', r.depth === 6 && r.time === '09:41' && /"depth":6/.test(r.stored), JSON.stringify(r));
r = await run(`app.settings.get('poolHeight')`);
check('thin tank: pool level raised', r === 11.5, String(r));
await reloaded(`document.getElementById('defaults').click()`);
r = await tank();
check('reset to defaults restores the tank', r.depth === 10 && r.grid === '19x9' && r.stored === null, JSON.stringify(r));
for (const bad of ['not json{', 'null', '7', '{"depth":"6","grid":"__proto__"}', '{"depth":999,"grid":"5x5"}']) {
  await run(`localStorage.clear(); sessionStorage.setItem('ferrofluid.resume', ${JSON.stringify(bad)}); localStorage.setItem('ferrofluid.tank', ${JSON.stringify(bad)})`);
  await open('?instant&time=12:34');
  r = await tank();
  check(`bad stored tank ignored: ${bad.slice(0, 24)}`, r.depth === 10 && r.grid === '19x9' && r.time === '12:34', JSON.stringify(r));
}
await run('localStorage.clear(); sessionStorage.clear()');

// ---------------------------------------------------------------- field view
await open('?instant&time=12:34');
const fieldState = () => run(`({ on: app.field.on, i: app.field.intensity, pressed: document.getElementById('field').getAttribute('aria-pressed'),
  legend: !document.getElementById('legend').hidden, stored: localStorage.getItem('ferrofluid.field') })`);
r = await fieldState();
check('field view is off by default', !r.on && r.pressed === 'false' && !r.legend, JSON.stringify(r));
await run(`document.getElementById('field').click()`);
r = await fieldState();
check('Field button turns it on, with the legend', r.on && r.pressed === 'true' && r.legend, JSON.stringify(r));
await run(`dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }))`);
r = await fieldState();
check('G toggles it', !r.on && r.pressed === 'false' && !r.legend, JSON.stringify(r));
await run(`document.getElementById('field').click(); const d = document.getElementById('set-field'); d.value = 1.1; d.dispatchEvent(new Event('input'))`);
await open('?instant&time=12:34');
r = await fieldState();
check('field view and intensity persist', r.on && r.i === 1.1 && r.legend, JSON.stringify(r));
r = await run(`(async () => { app.setMode('freeform'); app.coils[60] = 1; document.getElementById('hand').click(); app.xray = 0.7;
  await T.sleep(800); const s = await app.solver.stats(); document.getElementById('hand').click(); return { nan: s.nan, fps: app.fps() }; })()`);
check('field view in freeform with X-ray and hand magnet', !r.nan && r.fps > 50, JSON.stringify(r));
await shot('ui-field.png');
for (const bad of ['not json{', 'null', '{"on":"yes","intensity":99}']) {
  await run(`localStorage.setItem('ferrofluid.field', ${JSON.stringify(bad)})`);
  await open('?instant&time=12:34');
  r = await fieldState();
  check(`bad stored field view ignored: ${bad}`, !r.on && r.i === 0.8, JSON.stringify(r));
}
await run('localStorage.clear(); sessionStorage.clear()');

// ---------------------------------------------------------------- magnet shapes
await open('?instant&time=12:34');
r = await run(`(async () => {
  app.settings.toggle(true);
  const sel = document.getElementById('set-magShape'), pol = document.getElementById('set-polarity');
  const shapes = [...sel.options].map(o => o.value), nans = [];
  app.setMode('freeform');
  for (const shape of shapes) { sel.value = shape; sel.dispatchEvent(new Event('change')); await T.sleep(500); if ((await app.solver.stats()).nan) nans.push(shape); }
  pol.value = 'alternate'; pol.dispatchEvent(new Event('change'));
  sel.value = 'ring'; sel.dispatchEvent(new Event('change'));
  const before = app.settings.get('magShape');
  sel.focus(); sel.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true })); const xray = app.xray;
  sel.blur();
  return { shapes: shapes.length, nans, before, xray, changed: document.querySelectorAll('#settings .row.changed').length };
})()`);
check('magnet shape and polarity apply live; keys in a choice do not act on the tank', r.shapes === 8 && !r.nans.length && r.before === 'ring' && r.xray === 0.6 && r.changed === 2, JSON.stringify(r));
await open('?instant&time=12:34');
r = await run(`({ shape: app.settings.get('magShape'), pol: app.settings.get('polarity') })`);
check('magnet shape persists', r.shape === 'ring' && r.pol === 'alternate', JSON.stringify(r));
r = await run(`(async () => { await T.sleep(2000); app.settings.reset(); app.setTime('15:07'); return [app.settings.get('magShape'), app.settings.get('polarity'), localStorage.getItem('ferrofluid.settings.v2')]; })()`);
check('reset restores the style magnets', `${r}` === 'style,alike,', JSON.stringify(r));
r = await run(FORMED);
check('the clock recovers once the default magnets are back', r.formed >= r.of - 2 && !r.stats.nan, `${r.formed}/${r.of}`);
for (const bad of ['{"user":{"ferrolic":{"magShape":"__proto__","polarity":7}}}', '{"user":{"ferrolic":{"magShape":"toString"}}}']) {
  await run(`localStorage.setItem('ferrofluid.settings.v2', ${JSON.stringify(bad)})`);
  await open('?instant&time=12:34');
  r = await run(`[app.settings.get('magShape'), app.settings.get('polarity')]`);
  check(`bad stored magnet ignored: ${bad.slice(20, 50)}`, `${r}` === 'style,alike', JSON.stringify(r));
}
await run('localStorage.clear(); sessionStorage.clear()');

// ---------------------------------------------------------------- movement settings
await open('?instant&time=12:34');
r = await run(`(async () => { const s = app.settings, o = () => app.clock.options;
  const a = [o().span, o().maxClaim, o().fallFrom, o().fallBy, o().launchGap, o().slew, s.get('slew')];
  for (const [k, v] of [['span', 3], ['maxClaim', 2], ['fallFrom', 1.2], ['launchGap', 1], ['slew', 150], ['hopTime', 0.3]]) s.set(k, v);
  const b = [o().span, o().maxClaim, o().fallFrom, o().fallBy, o().launchGap, +o().slew.toFixed(3)];
  app.setTime('20:08'); await T.sleep(5000);
  const nan = (await app.solver.stats()).nan;
  s.reset(); const c = [o().span, o().maxClaim, o().fallFrom, o().fallBy, o().launchGap, o().slew, o().hopTime];
  app.setTime('09:41');
  return { a, b, c, nan }; })()`);
check('movement sliders reach the controller and reset to the defaults exactly', `${r.a}` === '2,5,0.75,1.15,0,40,32.5' && `${r.b}` === '3,2,1.2,1.6,1,8.667' && `${r.c}` === '2,5,0.75,1.15,0,40,0.48' && !r.nan, JSON.stringify(r));
r = await run(FORMED);
check('the clock recovers after the movement settings are put back', r.formed >= r.of - 2 && !r.stats.nan, `${r.formed}/${r.of}`);
r = await run(`(async () => { app.settings.setStyle('spiky'); const off = document.getElementById('set-span').disabled, has = 'span' in app.clock.options; app.settings.setStyle('ferrolic');
  return { off, has, on: !document.getElementById('set-span').disabled, span: app.clock.options.span }; })()`);
check('slug movement rows are off in Spiky', r.off && !r.has && r.on && r.span === 2, JSON.stringify(r));
await run('localStorage.clear(); sessionStorage.clear()');

// ---------------------------------------------------------------- fluid recipe
await open('?instant&time=12:34');
const recipe = `(async () => { const P = (await import('/src/config.js')).PARAMS; return [P.conc, P.surfactant, P.Ms, P.muR, P.rho, P.nu, P.filmNu, P.sigma, P.contactAngle, P.poolHeight]; })()`;
const dflt = await run(recipe);
check('default fluid is exactly the style\u2019s', `${dflt}` === '2.1,1,9500,2.5,1210,0.00002,2e-7,0.019,65,8.5', `${dflt}`);
r = await run(`(async () => { const s = app.settings; s.set('conc', 4); const a = [s.get('Ms'), s.get('muR'), s.get('rho'), s.get('nu')];
  const out = document.querySelector('output[for="set-Ms"]').textContent;
  s.set('Ms', 12); s.set('surfactant', 3); const b = [s.get('Ms'), s.get('sigma'), s.get('contactAngle')];
  return { a, out, b, stored: JSON.parse(localStorage.getItem('ferrofluid.settings.v2')).user.ferrolic }; })()`);
check('recipe sliders move the rows they govern, which can then be changed', Math.abs(r.a[0] - 18.0952) < 0.01 && Math.abs(r.a[1] - 3.857) < 0.01 && r.a[2] > 1280 && r.a[3] > 20 && r.out === '18.1 kA/m' && r.b[0] === 12 && r.b[1] < 19 && r.b[2] < 65 && r.stored.conc === 4 && r.stored.Ms === 12 && !('sigma' in r.stored), JSON.stringify(r));
await open('?instant&time=12:34');
r = await run(`({ Ms: app.settings.get('Ms'), muR: app.settings.get('muR'), conc: app.settings.get('conc'), s: app.settings.get('surfactant') })`);
check('recipe and hand-set rows persist', r.Ms === 12 && Math.abs(r.muR - 3.857) < 0.01 && r.conc === 4 && r.s === 3, JSON.stringify(r));
r = await run(`(async () => { app.settings.set('conc', 4); document.querySelector('output[for="set-conc"]').dispatchEvent(new MouseEvent('dblclick')); const a = app.settings.get('Ms');
  app.settings.set('conc', 0.5); app.settings.set('rhoCarrier', 1200); const c = app.settings.get('rhoCarrier'), rho = app.settings.get('rho');
  app.settings.reset(); return { a, c, rho }; })()`);
const back = await run(recipe);
check('resetting a recipe row and reset to defaults bring the defaults back exactly; carrier stays lighter', r.a === 9.5 && r.c <= r.rho - 30 + 1e-6 && `${back}` === `${dflt}`, `${JSON.stringify(r)} ${back}`);
r = await run(`(async () => { app.settings.set('poolHeight', 14); const out = document.querySelector('output[for="set-poolHeight"]').textContent; document.getElementById('refill').click(); await T.sleep(600);
  const v = (await app.solver.stats()).volume; app.settings.reset(); return { out, v }; })()`);
check('total fluid is shown in mL and applies on refill', r.out === '30.9 mL (14.0 mm)' && Math.abs(r.v / 30864 - 1) < 0.03, JSON.stringify(r));
for (const bad of ['{"user":{"ferrolic":{"conc":99,"surfactant":-1}}}', '{"user":{"ferrolic":{"conc":"4","surfactant":null}}}']) {
  await run(`localStorage.setItem('ferrofluid.settings.v2', ${JSON.stringify(bad)})`);
  await open('?instant&time=12:34');
  r = await run(recipe);
  check(`bad stored recipe ignored: ${bad.slice(20, 50)}`, `${r}` === `${dflt}`, `${r}`);
}
await run('localStorage.clear(); sessionStorage.clear()');

// ---------------------------------------------------------------- render quality
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
await open('?instant&time=12:34');
const res = `(() => { const c = document.getElementById('view'); return { ...app.quality, canvas: c.width, pressed: [...document.querySelectorAll('[id^=quality-]')].filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.id), text: document.getElementById('resolution').textContent }; })()`;
const stillSoon = async () => { for (let i = 0; i < 80; i++) { if (await run('app.quality.still')) return true; await sleep(250); } return false; };
await run('app.settings.toggle(true)');
const rested = await stillSoon();
await run('T.sleep(1200)');
r = await run(res);
check('auto on a 2x display: the canvas has the full resolution, and a still picture is rendered at it', rested && r.mode === 'auto' && r.canvas === 2880 && r.width === 2880 && `${r.pressed}` === 'quality-auto' && /2880 . 1800 \(2\.00.\), refined/.test(r.text), JSON.stringify(r));
r = await run(`(async () => { app.setTime('20:08'); await T.sleep(1500); return { still: app.quality.still, width: app.quality.width, scale: app.quality.scale }; })()`);
check('a change of time ends the refinement; auto never goes under 1.5x while keeping up', !r.still && r.width >= 2159 && r.scale >= 0.74, JSON.stringify(r));
await run(`document.getElementById('quality-max').click()`);
await run('T.sleep(1500)');
r = await run(res);
check('Maximum keeps the full resolution while things move', r.mode === 'max' && r.width === 2880 && r.quality === 2 && `${r.pressed}` === 'quality-max', JSON.stringify(r));
await run(`app.settings.toggle(false); document.getElementById('settingsBtn').click(); document.getElementById('quality-high').click()`);
await open('?instant&time=12:34');
r = await run(res);
check('the quality choice persists; High never lowers the resolution', r.mode === 'high' && r.scale === 1 && `${r.pressed}` === 'quality-high', JSON.stringify(r));
r = await run(`(async () => { await T.sleep(2500); const y = app.goal.yaw; T.drag([200, 120], [260, 120]); await T.sleep(100); return { still: app.quality.still }; })()`);
check('turning the view ends the refinement', !r.still, JSON.stringify(r));
await run(`localStorage.setItem('ferrofluid.quality', 'ultra')`);
await open('?instant&time=12:34');
r = await run('app.quality.mode');
check('bad stored quality ignored', r === 'auto', r);
await run('localStorage.clear(); sessionStorage.clear()');

// ---------------------------------------------------------------- phone
await size(375, 812, true);
await open('?instant&time=12:34');
await run(`(async () => { await T.sleep(2000); app.settings.toggle(true); await T.sleep(800); })()`);
r = await run(`(() => { const a = document.getElementById('settings').getBoundingClientRect(), b = document.getElementById('panel').getBoundingClientRect();
  const rows = document.querySelector('#settings .rows'); return { bottom: a.bottom, bar: b.top, left: a.left, right: a.right, scrolls: rows.scrollHeight > rows.clientHeight, rows: rows.clientHeight, wide: document.documentElement.scrollWidth }; })()`);
check('375 px: panel clear of the toolbar, scrolls, fits', r.bottom <= r.bar && r.left >= 0 && r.right <= 375 && r.scrolls && r.rows > 200 && r.wide <= 375, JSON.stringify(r));
await shot('ui-phone-settings.png');
await run(`app.settings.toggle(false); app.setMode('freeform')`);
await run('T.sleep(1200)');
await shot('ui-phone-freeform.png');

// ---------------------------------------------------------------- the demos page
await run('app.settings.toggle(true)');
check('the settings link to the demos', await run(`document.getElementById('demosLink').getAttribute('href') === 'demos.html'`));
await run(`localStorage.setItem('ferrofluid.tank', '{"depth":6,"grid":"25x12"}')`);
await size(1280, 720);
await send('Page.navigate', { url: new URL('demos.html', URL0 + 'x').href });
const until = async code => { for (let i = 0; i < 300; i++) { if (await run(`!!(${code})`).catch(() => false)) return true; await sleep(100); } return false; };
await until('window.demos && demos.ready');
const text = () => run(`document.getElementById('readouts').innerText.replace(/\\n/g, ' ')`);
const tab = id => run(`document.querySelector('#tabs [data-id=${id}]').click()`);
const press = sel => run(`document.querySelector(${JSON.stringify(sel)}).click()`);
check('demos open in the standard tank, on the film, with a link back', await run(`(async () => { const c = await import('./src/config.js'); return c.GRID === '19x9' && c.DEPTH === 10 && demos.scene === 'film' && document.getElementById('back').getAttribute('href') === './'; })()`));
await until('demos.t > 4');
r = await text(); await press('#controls .toggle'); await until('/100 %/.test(document.getElementById("readouts").innerText)'); const r2 = await text();
check('film: tiles sleep, and all wake with sleeping off', +/AWAKE (\d+)/.exec(r)[1] < 40 && /AWAKE 100/.test(r2), `${r} | ${r2}`);
for (const id of ['shape', 'sensing', 'glass', 'smoothing']) {
  await tab(id); await until('demos.t > 2.5');
  r = await run(`({ scene: demos.scene, t: demos.t, controls: document.querySelectorAll('#controls button, #controls input, #controls select').length, rows: document.querySelectorAll('#readouts dt').length, hash: location.hash })`);
  check(`demo ${id} runs with its controls`, r.scene === id && r.controls > 0 && r.rows > 0 && r.hash === `#${id}`, JSON.stringify(r));
}
await press('[data-value=off]'); await until('demos.t > 6');
r = +/ROUGHNESS (\d+)/i.exec(await text())[1];
await press('[data-value=normal]'); await press('#restart'); await until('demos.t > 3 && demos.t < 4');
const smooth = +/ROUGHNESS (\d+)/i.exec(await text())[1];
check('smoothing: off roughens the surface, Restart with it normal is smooth', r > 1000 && smooth < 100, `${r} um, then ${smooth} um`);
r = await run(`(async () => { const a = demos.frames; document.getElementById('stage').style.display = 'none'; await new Promise(f => setTimeout(f, 500)); const b = demos.frames; await new Promise(f => setTimeout(f, 500)); const c = demos.frames; document.getElementById('stage').style.display = ''; return [a, b, c]; })()`);
check('nothing is simulated while the tank is out of sight', r[2] === r[1], JSON.stringify(r));
await size(375, 812, true); await sleep(500);
r = await run(`({ wide: document.documentElement.scrollWidth, card: document.getElementById('card').getBoundingClientRect().toJSON(), stage: document.getElementById('stage').clientHeight })`);
check('375 px: demos fit', r.wide <= 375 && r.card.right <= 375 && r.card.bottom <= 812 && r.stage > 200, JSON.stringify(r));
await run('localStorage.clear()');

check('no console errors or warnings', problems.length === 0, problems.slice(0, 5).join(' | '));
console.log(failures ? `${failures} FAILED` : 'all ui checks passed');
finish();
