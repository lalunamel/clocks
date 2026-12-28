// Browser checks for freeform mode and the settings panel, with real WebGPU in headless Chrome.
//   node dev/ui-test.js [group ...] [--times]       (in the harness's shared browser, see dev/README.md; screenshots go to
//   dev/out/ui-*.png). Groups: freeform mouse settings tank field quality demos; none given = all. --times prints what each
//   check took.
// Waits for the simulation are fast-forwarded (tools/harness/warp.js: __warp, here T.warp): the app's own frames with a
// 60 Hz clock, not drawn; T.pass the same without stepping the fluid, for waits on the controls and the view alone. Most
// blocks run side by side, each in a page of its own; the frame rate checks and render quality follow, with nothing else. Real time is kept where real time is what is tested: frame rates, the panel's idle timer, what
// the page does when out of sight, and how the picture is refined. Checks that only need some digit to form use the
// one-digit tank (?tank=digit), with 13 magnets lit, and require every one of them where 2 of 41 short was let by before.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from '../tools/harness/daemon-client.mjs';
import { serve } from '../tools/harness/server.mjs';
import { VERSION } from '../src/config.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const GROUPS = ['freeform', 'mouse', 'settings', 'tank', 'field', 'quality', 'demos'];
const args = process.argv.slice(2), times = args.includes('--times'), asked = args.filter(a => a !== '--times');
for (const a of asked) if (!GROUPS.includes(a)) { console.error(`no group ${a}; groups: ${GROUPS.join(' ')}`); process.exit(2); }
const wanted = g => !asked.length || asked.includes(g);
const server = await serve(root, path.join(root, 'dev/snapshots')), URL0 = server.url;
const cdp = await connect('ui-test');
const WARP = fs.readFileSync(path.join(root, 'tools/harness/warp.js'), 'utf8');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
const everything = [];          // console errors and warnings of every page
function finish() {
  server.close(); cdp.close();
  setTimeout(() => process.exit(failures ? 1 : 0), 100);
}
setTimeout(() => { console.log('TIMEOUT'); failures++; finish(); }, 900000);
// ---- helpers that live in the page
// a raise from the pool takes about 20 s, at startup and after freeform alike: poll until the digits stand
const FORMED = `(async () => { let n = 0, of = 1; for (let k = 0; k < 40 && n < of; k++) { await T.warp(1);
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
  const warp = (s, until) => __warp(s, until);
  const pass = s => __warp(s, null, { fluid: false });      // time for the controls and the view only
  return { sleep, warp, pass, idx, at, mag, ev, click, drag, lit, canvas };
})();`;
// (only for checks that need no particular tank: a tank of one digit, 3.4 times as fast)
const ONE = 'tank=digit';
// writing into storage by hand: under the current version, or the app discards it at the next load
const PUT = entries => Object.entries({ 'ferrofluid.version': VERSION, ...entries }).map(([k, v]) => `localStorage.setItem('${k}', ${JSON.stringify(v)})`).join('; ');
const STORED = `localStorage.getItem('ferrofluid.store')`;
/** a page with its own storage, and what the checks use on it */
async function newEnv(label, every = 1) {
  const page = await cdp.newPage();
  await page.call('Page.addScriptToEvaluateOnNewDocument', { source: `window.__every = ${every};\n${WARP}` });
  // (without it the browser calls every window but the newest hidden, and the app stops its loop when hidden)
  await page.call('Emulation.setFocusEmulationEnabled', { enabled: true });
  const send = page.send, problems = page.problems;
  const run = async code => {
    const r = await send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true });
    if (r.error) throw new Error(r.error.message);
    if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description);
    return r.result.result.value;
  };
  const size = (width, height, mobile = false) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  const shot = async name => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(path.join(root, 'dev/out'), { recursive: true });
    fs.writeFileSync(path.join(root, 'dev/out', name), Buffer.from(r.result.data, 'base64'));
  };
  let lastAt = Date.now();
  const check = (name, ok, extra = '') => {
    if (!ok) failures++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${extra}${times ? ` [${((Date.now() - lastAt) / 1000).toFixed(1)} s ${label}]` : ''}`);
    lastAt = Date.now();
  };
  // wait for the page that replaces this one (marked stale) to be up
  const loaded = async (ready = '!!(window.app && app.ready)') => {
    for (let i = 0; i < 750; i++) { await sleep(20); if (await run(`!window.stale && ${ready}`).catch(() => false)) return true; }
    return false;
  };
  const open = async (query = '') => {
    await run('window.stale = true').catch(() => {});
    await send('Page.navigate', { url: URL0 + query });
    await loaded();
    await run(HELPERS);
  };
  // every block starts from empty storage
  const clean = async () => {
    if (!(await run('location.href')).startsWith(URL0)) { await send('Page.navigate', { url: URL0 + '?ui=0' }); await loaded(); }
    await run('localStorage.clear(); sessionStorage.clear()');
  };
  const reloaded = async code => {
    await run(`window.stale = true; ${code}`);
    await loaded();
    await run(HELPERS);
  };
  const key = k => `dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true }))`;
  const close = async () => { everything.push(...problems); await page.close(); };
  return { label, send, run, size, shot, check, open, clean, loaded, reloaded, problems, key, close };
}
/** a block that throws is a failure of its own; the others go on */
const guard = async (E, f) => {
  try { await f(); } catch (e) { failures++; console.log(`FAIL ${E.label} did not finish: ${e.message.split('\n')[0]}`); }
};

async function freeform(E) {
  const { send, run, size, shot, check, open, clean, loaded, reloaded, problems, key } = E;
  let r;
  await clean();
await size(1280, 720);
await open('?mode=freeform');
await run('T.warp(1.2)');
r = await run(`({mode: app.mode, xray: app.xray, lit: T.lit().length, label: T.canvas.getAttribute('aria-label'), hint: document.getElementById('hint').textContent,
  clockHidden: getComputedStyle(document.getElementById('live').parentElement).display})`);
check('?mode=freeform starts there', r.mode === 'freeform' && r.lit === 0 && r.xray === 0.6 && r.clockHidden === 'none', JSON.stringify(r));

r = await run(`(async () => { const i = T.idx(3, 5); T.click(T.mag(i)); const on = T.lit(); await T.pass(0.3); const cur = app.freeform.currents[i];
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
  await T.pass(0.6);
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
  await T.pass(1.5);
  const want = [T.idx(3, 9), T.idx(4, 11), T.idx(5, 12), T.idx(2, 10)];
  for (const i of want) T.click(T.mag(i));
  const got = T.lit();
  T.ev('pointermove', T.mag(T.idx(4, 13)), { buttons: 0 });
  await T.pass(0.5);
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
  await T.pass(3.5); await T.warp(1);
  const s = await app.solver.stats(); const n = T.lit().length; app.freeform.clear();
  return { nan: s.nan, n };
})()`);
check('NaN reset in freeform keeps the lit coils', r.nan === false && r.n === 3, JSON.stringify(r));
for (let i = problems.length - 1; i >= 0; i--) if (/produced NaN/.test(problems[i])) problems.splice(i, 1);

// ---------------------------------------------------------------- clock <-> freeform
await open(`?instant&time=12:38&${ONE}`);
await run('T.warp(2.5)');
r = await run(`(async () => {
  const digits = app.clock.targetCells().sort((a, b) => a - b);
  app.setMode('freeform');
  const same = String(T.lit()) === String(digits), xray = app.xray;
  app.setMode('clock'); const restored = app.xray;
  app.setMode('freeform'); const back = String(T.lit()) === String(digits);
  window.__every = 1;              // (a frame or two between flips, as live)
  for (let k = 0; k < 31; k++) { app.setMode(k % 2 ? 'freeform' : 'clock'); await T.sleep(30); }
  window.__every = ${BESIDE};
  return { n: digits.length, same, xray, restored, back, mode: app.mode };
})()`);
check('entering freeform keeps the digits lit; X-ray raised and restored; rapid flipping', r.same && r.back && r.xray === 0.6 && r.restored === 0 && r.mode === 'clock', JSON.stringify(r));
await run(`app.setTime('15:08')`);
r = await run(FORMED);
check('freeform -> clock raises the digits again', r.time === '15:08' && r.formed === r.of && !r.stats.nan, `${r.formed}/${r.of}`);
await shot('ui-reformed.png');
r = await run(`(async () => { app.setMode('freeform'); const x = document.getElementById('xray'); x.value = 0.2; x.dispatchEvent(new Event('input')); app.setMode('clock'); return app.xray; })()`);
check('a moved X-ray slider is left alone', r === 0.2, String(r));
}

async function mouse(E) {
  const { send, run, size, shot, check, open, clean, loaded, reloaded, problems, key } = E;
  let r;
  await clean();
await size(1280, 720);
await open('?time=12:34');
r = await run(`(async () => {
  await T.pass(0.5);
  const view = () => [app.camera.yaw, app.camera.pitch, app.goal.yaw, app.goal.pitch, app.goal.x, app.goal.y].map(v => +v.toFixed(5)).join();
  const before = view();
  for (const p of [[5, 5], [1270, 700], [640, 100]]) T.ev('pointermove', p, { buttons: 0 });
  await T.pass(0.6);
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
    Object.assign(app.goal, { zoom, yaw, pitch }); await T.pass(0.9);
    const from = [500, 320], to = [640, 390];
    const at = app.renderer.pick(from[0] * T.canvas.width / innerWidth, from[1] * T.canvas.height / innerHeight, app.camera, 0);
    const o = { button: 1, buttons: 4 };
    const painted = String(T.lit());
    const down = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: from[0], clientY: from[1], pointerId: 1, pointerType: 'mouse', ...o });
    T.canvas.dispatchEvent(down);
    T.ev('pointermove', to, { buttons: 4 }); await T.pass(0.15);
    const now = T.at(at.x, at.y, 0), painting = String(T.lit()) !== painted;
    T.ev('pointerup', to, o);
    out.push({ zoom, off: Math.hypot(now[0] - to[0], now[1] - to[1]), moved: Math.hypot(app.goal.x, app.goal.y), turned: app.goal.yaw !== yaw, prevented: down.defaultPrevented, painting });
  }
  const md = new MouseEvent('mousedown', { button: 1, bubbles: true, cancelable: true }); T.canvas.dispatchEvent(md);
  // far past the edge: the centre stays on the panel; zooming keeps a panned view where it is
  dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true })); await T.pass(0.9);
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
}

async function settings(E) {
  const { send, run, size, shot, check, open, clean, loaded, reloaded, problems, key } = E;
  let r;
  await clean();
await size(1280, 720);
await open('?instant&time=12:34');
r = await run(`(async () => {
  const s = app.settings;
  const input = document.getElementById('set-tension'); input.value = 17; input.dispatchEvent(new Event('input'));    // (position 17 of 100: 120 %)
  s.set('speed', 70); s.set('rho', 1100); s.set('rhoCarrier', 1350);
  return { carrier: s.get('rhoCarrier'), sigma: s.get('sigma'), changed: document.querySelectorAll('#settings .row.changed').length,
    hop: app.clock.options.hopTime, stored: ${STORED} };
})()`);
check('live change, carrier held below the fluid, rows marked', r.carrier === 1070 && r.sigma === 22.8 && r.changed === 2 && Math.abs(r.hop - 0.48 / Math.sqrt(0.7)) < 1e-9, JSON.stringify(r));
await open('?instant&time=12:34');
r = await run(`({ t: app.settings.get('tension'), sigma: app.settings.get('sigma'), v: app.settings.get('speed'), rho: app.settings.get('rho'), stored: ${STORED} })`);
check('settings persist across a reload; values without a control are not stored', r.t === 120 && r.sigma === 22.8 && r.v === 70 && r.rho === 1162.48 && !/rho|sigma/.test(r.stored), JSON.stringify(r));
await open('?instant&time=12:34&p=%7B%22sigma%22%3A0.012%7D&hop=0.6');
r = await run(`(() => { const a = app.settings.get('sigma'), h = app.clock.options.hopTime; app.settings.set('thickness', 120);
  return { a, h, stored: JSON.parse(${STORED}).user.smooth }; })()`);
check('URL overrides win and are not stored', r.a === 12 && r.h === 0.6 && JSON.stringify(r.stored) === '{"tension":120,"speed":70,"thickness":120}', JSON.stringify(r));
r = await run(`(async () => {
  document.getElementById('settingsBtn').click();
  document.querySelector('output[for="set-thickness"]').dispatchEvent(new MouseEvent('dblclick'));
  const one = [app.settings.get('thickness'), app.settings.get('drag')];
  document.getElementById('defaults').click();
  return { one, sigma: app.settings.get('sigma'), changed: document.querySelectorAll('#settings .row.changed').length, stored: ${STORED} };
})()`);
check('per-row reset and reset to defaults', `${r.one}` === '100,22' && r.sigma === 19 && r.changed === 0 && r.stored === null, JSON.stringify(r));
for (const bad of ['not json{', 'null', '[1,2]', '{"user":{"smooth":{"tension":1e9,"thickness":"x","__proto__":1,"nope":3,"speed":null,"sigma":12,"drag":20}}}',
  '{"preset":"standard","user":{"standard":{"tension":120,"thickness":120}}}']) {
  await run(`localStorage.clear(); ${PUT({ 'ferrofluid.store': bad })}`);
  await open('?instant&time=12:34');
  r = await run(`(async () => { await T.pass(0.3); return { ready: app.ready, v: ['tension', 'thickness', 'speed', 'sigma', 'drag'].map(k => app.settings.get(k)) }; })()`);
  check(`bad stored data ignored: ${bad.slice(0, 20)}`, r.ready && `${r.v}` === '100,100,100,19,22', JSON.stringify(r));
}
// saved choices last as long as the version (config.js): settings, tank, quality, field view, hours
const KEPT = `({ preset: app.settings.preset, tension: app.settings.get('tension'), quality: app.quality.mode, field: app.field.on, hours: document.getElementById('hours').textContent,
  keys: Object.keys(localStorage).sort().join(), v: localStorage.getItem('ferrofluid.version'),
  tank: (async () => { const c = await import('/src/config.js'); return c.DEPTH + ' ' + c.GRID; })() })`;
const read = () => run(`(async () => { const o = ${KEPT}; return { ...o, tank: await o.tank }; })()`);
const saved = { 'ferrofluid.store': '{"preset":"honey","user":{"honey":{"tension":120}}}', 'ferrofluid.tank': '{"depth":6,"grid":"25x12"}',
  'ferrofluid.quality': 'high', 'ferrofluid.field': '{"on":true}', hours: '12' };
const discarded = r => r.preset === 'smooth' && r.tension === 100 && r.quality === 'auto' && !r.field && r.hours === '24h' && r.tank === '10 19x9' && !/store|settings|tank|quality|hours/.test(r.keys) && r.v === VERSION;
await run(`localStorage.clear(); ${PUT(saved)}`);
await open('?instant&time=12:34');
r = await read();
check('choices saved under this version survive a reload', r.preset === 'honey' && r.tension === 120 && r.quality === 'high' && r.field && r.hours === '12h' && r.tank === '6 25x12', JSON.stringify(r));
await run(`localStorage.setItem('ferrofluid.version', 'an earlier one')`);
await open('?instant&time=12:34');
r = await read();
check('choices saved under another version are discarded', discarded(r), JSON.stringify(r));
const old = { ...saved, 'ferrofluid.settings.v2': '{"preset":"honey","user":{"ferrolic":{"sigma":17}}}', 'ferrofluid.settings': '{"sigma":12}' };
delete old['ferrofluid.store'];
await run(`localStorage.clear(); ${Object.entries(old).map(([k, v]) => `localStorage.setItem('${k}', ${JSON.stringify(v)})`).join('; ')}`);
await open('?instant&time=12:34');
r = await read();
check('stores from before there were versions are discarded and removed', discarded(r) && await run(`app.settings.get('sigma')`) === 19, JSON.stringify(r));
// the combined sliders: both ends move what is under them, the middle is the look
await run('localStorage.clear()');
await open('?instant&time=12:34');
r = await run(`(async () => { const s = app.settings, o = () => app.clock.options;
  const names = ['conc', 'H0', 'sigma', 'nu', 'drag', 'timeScale', 'hopTime', 'slew', 'launchGap', 'span', 'maxClaim'];
  const all = () => names.map(k => s.get(k));
  const shown = () => [...document.querySelectorAll('#settings .rows input, #settings .rows select')].map(x => x.id.slice(4));
  const look = all(), ends = {};
  for (const k of ['magnetism', 'tension', 'thickness', 'speed', 'slug']) for (const end of ['min', 'max']) {
    s.set(k, s.specs[k][end]); ends[k + '-' + end] = all().flatMap((v, i) => v === look[i] ? [] : [names[i] + (v > look[i] ? '+' : '-')]).join(' '); s.reset(k);
  }
  return { look, back: all(), ends, shown: shown() }; })()`);
check('the panel has the few sliders, and no more', `${r.shown}` === 'magnetism,tension,thickness,speed,slug,volumePerBlob,depth,magShape,poolHeight', `${r.shown}`);
const ENDS = { 'magnetism-min': 'conc- H0- nu-', 'magnetism-max': 'conc+ nu+', 'tension-min': 'sigma-', 'tension-max': 'sigma+',
  'thickness-min': 'nu- drag-', 'thickness-max': 'nu+ drag+', 'speed-min': 'timeScale- hopTime+ slew+ launchGap+', 'speed-max': 'timeScale+ hopTime- slew-',
  'slug-min': 'span- maxClaim-', 'slug-max': 'span+ maxClaim+' };
check('each combined slider moves its values both ways and back to the look', `${r.look}` === `${r.back}` && Object.entries(ENDS).every(([k, v]) => r.ends[k] === v), JSON.stringify(r));
// the percent sliders: the look's 100 in the middle of the track, the ends at its ends, the number beside it in %
r = await run(`(() => ['tension', 'thickness', 'speed'].map(k => { const i = document.getElementById('set-' + k), out = document.querySelector('output[for="set-' + k + '"]');
  const at = p => { i.value = p; i.dispatchEvent(new Event('input')); return [app.settings.get(k), out.textContent, +i.value]; };
  const r = [at(-100), at(100), at(0)]; app.settings.reset(k); return r; }))()`);
check('centred sliders: ends and middle of the track give what is shown', JSON.stringify(r) === JSON.stringify([
  [[30, '30 %', -100], [300, '300 %', 100], [100, '100 %', 0]], [[20, '20 %', -100], [500, '500 %', 100], [100, '100 %', 0]], [[10, '10 %', -100], [300, '300 %', 100], [100, '100 %', 0]]]), JSON.stringify(r));
// what is held back where values together would break the surface up (dev/settings-ends.mjs, SURVIVE=1)
r = await run(`(async () => { const P = (await import('/src/config.js')).PARAMS, s = app.settings, read = () => [P.conc, P.sigma, +(P.dtSub * 840).toFixed(3), P.H0, +(P.nu * 1e6).toFixed(2)];
  const look = read();
  s.set('tension', 30); const loose = P.sigma; s.set('magnetism', 100); const strong = read();
  s.set('tension', 300); const tight = read(); s.reset(); s.set('magnetism', 100); s.set('magShape', 'barH'); const bars = P.conc;
  s.reset(); return { look, loose, strong, tight, bars, back: read() }; })()`);
check('surface tension, substep and the bar poles\u2019 concentration are limited only far out, and come back exactly', Math.abs(r.loose - 0.0057) < 1e-9 && r.strong[0] === 2.5 && r.strong[1] === 0.019
  && r.tight[1] === 0.057 && Math.abs(r.tight[2] - 0.707) < 1e-3 && r.strong[4] <= 27 && r.bars === 2.1 && `${r.back}` === `${r.look}` && r.look[2] === 1 && r.look[3] === 100000, JSON.stringify(r));
// 12 / 24 hour button: the display changes, and the choice is kept
await run('localStorage.clear()');
const HOURS = `({ time: app.clock.state.time, button: document.getElementById('hours').textContent, stored: localStorage.getItem('hours') })`;
await open('?instant&time=15:08');
const h24 = await run(HOURS);
await run(`document.getElementById('hours').click()`);
const h12 = await run(HOURS);
await open('?instant&time=15:08');
const kept = await run(HOURS);
await run(`document.getElementById('hours').click()`);
const back = await run(HOURS);
check('12/24 hour button changes the display and is saved', h24.time === '15:08' && h24.button === '24h' && h12.time === '3:08' && h12.button === '12h' && h12.stored === '12'
  && kept.time === '3:08' && kept.button === '12h' && back.time === '15:08' && back.stored === '24', JSON.stringify({ h24, h12, kept, back }));
await run('localStorage.clear()');
// the steep-surface correction: on in the app, off with ?feedback=off (what the solver last ran)
const FAR = `(async () => { await T.warp(0.3); return app.solver.farField; })()`;
await open(`?instant&time=00:08&${ONE}`);
const farOn = await run(FAR);
await open(`?instant&time=00:08&feedback=off&${ONE}`);
const farOff = await run(FAR);
check('steep-surface correction on by default, off with ?feedback=off', farOn === true && farOff === false, JSON.stringify({ farOn, farOff }));
}

async function saved(E) {
  const { run, check, open, clean, size } = E;
  let r;
  await size(1280, 720);
  await clean();
  await open('?instant&time=12:34');
// a link with the removed Spiky style
await open(`?instant&time=00:08&style=spiky&${ONE}`);
r = await run(FORMED);
const got = await run(`({ sigma: app.settings.get('sigma'), Ms: app.settings.get('Ms'), picker: !!document.querySelector('#settings fieldset.style, #style-spiky') })`);
check('?style=spiky gives the normal clock', r.formed === r.of && !r.stats.nan && got.sigma === 19 && got.Ms === 4.523809524 && !got.picker, `${r.formed}/${r.of} ${JSON.stringify(got)}`);
await run('localStorage.clear()');
await open(`?instant&time=00:08&${ONE}`);
await run(`(async () => { app.setMode('freeform'); app.settings.set('sigma', 17); app.settings.reset(); await T.warp(0.5); app.setMode('clock'); })()`);
r = await run(FORMED);
check('reset to defaults in freeform, then back to the clock', r.formed === r.of && !r.stats.nan, `${r.formed}/${r.of}`);
await run('localStorage.clear()');
await open('?instant&time=12:34');

r = await run(`(async () => {
  await T.warp(1.5);
  app.settings.set('poolHeight', 10); document.getElementById('refill').click();
  const off = app.coils.every(v => v === 0);
  return off;
})()`);
const refilled = await run(FORMED);
check('Refill tank (clock) raises the digits again', r && refilled.formed >= refilled.of - 1, `${refilled.formed}/${refilled.of}`);
r = await run(`(async () => { app.setMode('freeform'); const n = T.lit().length; document.getElementById('refill').click(); await T.pass(0.3);
  return { n, after: T.lit().length, disabled: ['slug', 'volumePerBlob', 'speed'].map(k => document.getElementById('set-' + k).disabled).join() }; })()`);
check('Refill tank (freeform) keeps the lit coils; clock rows disabled', r.n > 20 && r.after === r.n && r.disabled === 'true,true,false', JSON.stringify(r));
}

async function tank(E) {
  const { send, run, size, shot, check, open, clean, loaded, reloaded, problems, key } = E;
  let r;
  await clean();
await size(1280, 720);
const tank = () => run(`(async () => { const c = await import('/src/config.js');
  return { grid: c.GRID, depth: c.DEPTH, mode: app.mode, time: app.clock.state.time, open: app.settings.open,
    disabled: document.getElementById('modeClock').disabled, stored: localStorage.getItem('ferrofluid.tank') }; })()`);
for (const [grid, cols, rows, pitch] of [['13x6', 13, 6, 20], ['19x9', 19, 9, 14], ['25x12', 25, 12, 10.5], ['31x15', 31, 15, 8.6]]) {
  await run('localStorage.clear(); sessionStorage.clear()');
  await open(`?mode=freeform&grid=${grid}`);
  r = await run(`(async () => {
    const c = await import('/src/config.js');
    const mag = (col, row) => T.at(c.magX(col), c.magY(row), c.POLE_Z);
    await T.pass(1.5);
    T.click(mag(2, 2)); const one = T.lit(); T.click(mag(2, 2));
    T.drag(mag(0, 1), mag(c.COLS - 1, 1)); const row = T.lit();
    await T.warp(0.5);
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
r = await run(`document.querySelector('output[for="set-volumePerBlob"]').textContent`);
check('finer grid: fluid per magnet shown for this grid', r === '162 mm³', r);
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
  await run(`localStorage.clear(); sessionStorage.setItem('ferrofluid.resume', ${JSON.stringify(bad)}); ${PUT({ 'ferrofluid.tank': bad })}`);
  await open('?instant&time=12:34');
  r = await tank();
  check(`bad stored tank ignored: ${bad.slice(0, 24)}`, r.depth === 10 && r.grid === '19x9' && r.time === '12:34', JSON.stringify(r));
}
await run('localStorage.clear(); sessionStorage.clear()');
}

async function field(E) {
  const { send, run, size, shot, check, open, clean, loaded, reloaded, problems, key } = E;
  let r;
  await clean();
await size(1280, 720);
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
await run(`document.getElementById('field').click()`);
await open('?instant&time=12:34');
r = await fieldState();
check('field view persists, at its one intensity', r.on && r.i === 0.8 && r.legend && !await run(`!!document.getElementById('set-field')`), JSON.stringify(r));
for (const bad of ['not json{', 'null', '{"on":"yes","intensity":99}']) {
  await run(PUT({ 'ferrofluid.field': bad }));
  await open('?instant&time=12:34');
  r = await fieldState();
  check(`bad stored field view ignored: ${bad}`, !r.on && r.i === 0.8, JSON.stringify(r));
}
await run('localStorage.clear(); sessionStorage.clear()');
}

async function magnets(E) {
  const { send, run, size, shot, check, open, clean, loaded, reloaded, problems, key } = E;
  let r;
  await clean();
await size(1280, 720);
await open(`?instant&time=00:08&${ONE}`);
r = await run(`(async () => {
  app.settings.toggle(true);
  const sel = document.getElementById('set-magShape');
  const shapes = [...sel.options].map(o => o.value), nans = [];
  app.setMode('freeform');
  for (const shape of shapes) { sel.value = shape; sel.dispatchEvent(new Event('change')); await T.warp(0.5); if ((await app.solver.stats()).nan) nans.push(shape); }
  app.settings.set('polarity', 'alternate');      // (no row: for the test tools)
  sel.value = 'ring'; sel.dispatchEvent(new Event('change'));
  const before = app.settings.get('magShape');
  sel.focus(); sel.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true })); const xray = app.xray;
  sel.blur();
  return { shapes: shapes.length, nans, before, xray, changed: document.querySelectorAll('#settings .row.changed').length };
})()`);
check('magnet shape and polarity apply live; keys in a choice do not act on the tank', r.shapes === 8 && !r.nans.length && r.before === 'ring' && r.xray === 0.6 && r.changed === 1, JSON.stringify(r));
await open(`?instant&time=00:08&${ONE}`);
r = await run(`({ shape: app.settings.get('magShape'), pol: app.settings.get('polarity') })`);
check('magnet shape persists; polarity, with no row, does not', r.shape === 'ring' && r.pol === 'alike', JSON.stringify(r));
r = await run(`(async () => { await T.warp(2); app.settings.reset(); app.setTime('15:08'); return [app.settings.get('magShape'), app.settings.get('polarity'), ${STORED}]; })()`);
check('reset restores the default magnets', `${r}` === 'style,alike,', JSON.stringify(r));
r = await run(FORMED);
check('the clock recovers once the default magnets are back', r.formed === r.of && !r.stats.nan, `${r.formed}/${r.of}`);
for (const bad of ['{"user":{"smooth":{"magShape":"__proto__","polarity":7}}}', '{"user":{"smooth":{"magShape":"toString"}}}']) {
  await run(PUT({ 'ferrofluid.store': bad }));
  await open(`?instant&time=00:08&${ONE}`);
  r = await run(`[app.settings.get('magShape'), app.settings.get('polarity')]`);
  check(`bad stored magnet ignored: ${bad.slice(18, 48)}`, `${r}` === 'style,alike', JSON.stringify(r));
}
await run('localStorage.clear(); sessionStorage.clear()');

// ---------------------------------------------------------------- movement settings
await open(`?instant&time=00:01&${ONE}`);
r = await run(`(async () => { const s = app.settings, o = () => app.clock.options;
  const a = [o().span, o().maxClaim, o().fallFrom, o().fallBy, o().launchGap, o().slew, s.get('slew')];
  for (const [k, v] of [['span', 3], ['maxClaim', 2], ['fallFrom', 1.2], ['launchGap', 1], ['slew', 150], ['hopTime', 0.3]]) s.set(k, v);
  const b = [o().span, o().maxClaim, o().fallFrom, o().fallBy, o().launchGap, +o().slew.toFixed(3)];
  app.setTime('20:08'); await T.warp(5);
  const nan = (await app.solver.stats()).nan;
  s.reset(); const c = [o().span, o().maxClaim, o().fallFrom, o().fallBy, o().launchGap, o().slew, o().hopTime];
  app.setTime('09:48');
  return { a, b, c, nan }; })()`);
check('movement sliders reach the controller and reset to the defaults exactly', `${r.a}` === '2,5,0.75,1.15,0,40,32.5' && `${r.b}` === '3,2,1.2,1.6,1,8.667' && `${r.c}` === '2,5,0.75,1.15,0,40,0.48' && !r.nan, JSON.stringify(r));
r = await run(FORMED);
check('the clock recovers after the movement settings are put back', r.formed === r.of && !r.stats.nan, `${r.formed}/${r.of}`);
await run('localStorage.clear(); sessionStorage.clear()');

// ---------------------------------------------------------------- fluid recipe
await open('?instant&time=12:34');
const recipe = `(async () => { const P = (await import('/src/config.js')).PARAMS; return [P.conc, P.surfactant, P.Ms, P.muR, P.rho, P.nu, P.filmNu, P.sigma, P.contactAngle, P.poolHeight]; })()`;
const dflt = await run(recipe);
const dragNow = () => run(`(async () => (await import('/src/config.js')).PARAMS.drag)()`);
check('default fluid is exactly Smooth\u2019s', `${dflt}` === '1,1,4523.809523809524,1.7142857142857142,1162.48,0.000019247892105128892,1.9247892105128892e-7,0.019,65,8.5' && await dragNow() === 22, `${dflt}`);
r = await run(`(async () => { const s = app.settings; s.set('conc', 4); const a = [s.get('Ms'), s.get('muR'), s.get('rho'), s.get('nu')];
  s.set('Ms', 12); s.set('surfactant', 3); const b = [s.get('Ms'), s.get('sigma'), s.get('contactAngle')];
  return { a, b, stored: ${STORED} }; })()`);
check('recipe values move those they govern, which can then be changed; none is stored', Math.abs(r.a[0] - 18.0952) < 0.01 && Math.abs(r.a[1] - 3.857) < 0.01 && r.a[2] > 1280 && r.a[3] > 20 && r.b[0] === 12 && r.b[1] < 19 && r.b[2] < 65 && !/conc|Ms|surfactant/.test(r.stored), JSON.stringify(r));
r = await run(`(async () => { app.settings.reset(); app.settings.set('conc', 4); app.settings.reset('conc'); const a = app.settings.get('Ms');
  app.settings.set('conc', 0.5); app.settings.set('rhoCarrier', 1200); const c = app.settings.get('rhoCarrier'), rho = app.settings.get('rho');
  app.settings.reset(); return { a, c, rho }; })()`);
const back = await run(recipe);
check('resetting a recipe value and reset to defaults bring the defaults back exactly; carrier stays lighter', r.a === 4.523809524 && r.c <= r.rho - 30 + 1e-6 && `${back}` === `${dflt}`, `${JSON.stringify(r)} ${back}`);
r = await run(`(async () => { app.settings.set('poolHeight', 14); const out = document.querySelector('output[for="set-poolHeight"]').textContent; document.getElementById('refill').click(); await T.warp(0.6);
  const v = (await app.solver.stats()).volume; app.settings.reset(); return { out, v }; })()`);
check('total fluid is shown in mL and applies on refill', r.out === '30.9 mL (14.0 mm)' && Math.abs(r.v / 30864 - 1) < 0.03, JSON.stringify(r));
for (const bad of ['{"user":{"smooth":{"magnetism":999,"tension":-1}}}', '{"user":{"smooth":{"magnetism":"40","tension":null}}}']) {
  await run(PUT({ 'ferrofluid.store': bad }));
  await open('?instant&time=12:34');
  r = await run(recipe);
  check(`bad stored slider ignored: ${bad.slice(18, 48)}`, `${r}` === `${dflt}`, `${r}`);
}
await run('localStorage.clear(); sessionStorage.clear()');
}

async function presets(E) {
  const { send, run, size, shot, check, open, clean } = E;
  let r;
  await size(1280, 720);
  await clean();
await open('?instant&time=12:34');
const STATE = `(async () => { const P = (await import('/src/config.js')).PARAMS, o = app.clock.options, looks = [...document.querySelectorAll('#settings .looks button')];
  return { preset: app.settings.preset, pressed: looks.filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.id), marked: looks.filter(b => b.classList.contains('changed')).map(b => b.id),
    rows: document.querySelectorAll('#settings .row.changed').length, button: document.getElementById('defaults').textContent,
    conc: P.conc, Ms: P.Ms, nu: P.nu, drag: P.drag, sigma: P.sigma, time: P.timeScale, vol: o.volumePerBlob, hop: o.hopTime, span: o.span,
    shown: ['thickness', 'volumePerBlob'].map(k => document.getElementById('set-' + k).value).join(), thickness: app.settings.get('thickness'),
    stored: ${STORED} }; })()`;
const click = id => run(`document.getElementById('${id}').click()`);
const fluid = `(async () => { const P = (await import('/src/config.js')).PARAMS; return [P.conc, P.Ms, P.muR, P.rho, P.nu, P.filmNu, P.sigma, P.contactAngle, P.drag, P.timeScale].join(); })()`;
const dflt = await run(fluid);
r = await run(`(() => { const first = document.querySelector('#settings .rows').firstElementChild, b = [...first.querySelectorAll('button')];
  return { first: first.className, names: b.map(x => x.querySelector('strong').textContent), lines: b.every(x => x.querySelector('span').textContent.length > 20) }; })()`);
const start = await run(STATE);
check('the looks are at the top of Settings, each with a line; smooth is chosen and nothing stored', r.first === 'looks' && `${r.names}` === 'Smooth,Honey,Jelly,Flow' && r.lines
  && `${start.pressed}` === 'preset-smooth' && start.stored === null && start.button === 'Reset to Smooth' && start.conc === 1 && start.drag === 22 && !start.rows && !start.marked.length, JSON.stringify({ r, start }));
await click('preset-honey');
r = await run(STATE);
check('choosing a preset applies it live, moves its sliders and is saved; nothing is marked changed', r.preset === 'honey' && `${r.pressed}` === 'preset-honey' && r.conc === 1.2 && r.drag === 35 && r.time === 0.65
  && r.vol === 250 && Math.abs(r.nu - 25e-6) < 1e-12 && r.shown === '0,250' && r.thickness === 100 && !r.marked.length && !r.rows && r.button === 'Reset to Honey' && JSON.parse(r.stored).preset === 'honey', JSON.stringify(r));
r = await run(`(() => { const d = document.getElementById('set-thickness'); d.value = -14; d.dispatchEvent(new Event('input')); return 1; })()`);
r = await run(STATE);
check('a slider moved afterwards marks the preset as changed', r.drag === 28 && `${r.marked}` === 'preset-honey' && r.rows === 1, JSON.stringify(r));
await open('?instant&time=12:34');
r = await run(STATE);
check('the preset and its change persist', r.preset === 'honey' && r.drag === 28 && r.conc === 1.2 && r.vol === 250, JSON.stringify(r));
await click('defaults');
r = await run(STATE);
check('reset returns to the chosen preset', r.preset === 'honey' && r.drag === 35 && !r.marked.length && !r.rows, JSON.stringify(r));
r = await run(`(async () => { app.settings.set('magnetism', 50); const a = [app.settings.get('nu'), app.settings.get('conc')];
  document.querySelector('output[for="set-magnetism"]').dispatchEvent(new MouseEvent('dblclick')); return { a, b: app.settings.get('nu'), c: app.settings.get('conc') }; })()`);
check('under a preset, magnetism leaves the preset\u2019s viscosity alone, and resetting it gives the preset\u2019s', r.a[0] === 25 && r.a[1] > 1.2 && r.b === 25 && r.c === 1.2, JSON.stringify(r));
await run(`app.settings.set('thickness', 90); app.settings.set('g', 5)`);
await click('preset-smooth');
r = await run(STATE);
const smoothAgain = await run(fluid);
check('smooth is as it was at the start, bit for bit in its parameters (a value without a row does not come along)', smoothAgain === dflt && await run(`app.settings.get('g')`) === 9.81 && r.vol === 230 && r.hop === 0.48 && r.span === 2 && !r.rows && !r.marked.length, `${smoothAgain} | ${JSON.stringify(r)}`);
await click('preset-honey');
r = await run(STATE);
check('a preset\u2019s own changes are still there on return', r.thickness === 90 && r.drag === 31.5 && `${r.marked}` === 'preset-honey', JSON.stringify(r));
// total fluid is the tank's: the same under every look
await run(`app.settings.choose('smooth'); app.settings.set('poolHeight', 9)`);
const pool = () => run(`app.settings.get('poolHeight')`);
await click('preset-honey');
const inHoney = await pool();
await click('preset-smooth');
check('total fluid is the same under every look', inHoney === 9 && await pool() === 9, `${inHoney}`);
// changed under another look, kept through switches, a reload and a link, and reset for all of them at once
await click('preset-honey');
await run(`app.settings.set('poolHeight', 10)`);
await click('preset-smooth');
const carried = [await pool()];
await open('?instant&time=12:34');
carried.push(await pool());
await open('?instant&time=12:34&preset=jelly');
carried.push(await pool());
const kept = await run(`Object.values(JSON.parse(${STORED}).user).filter(c => 'poolHeight' in c).length`);
await click('defaults');
for (const name of ['honey', 'smooth']) { await click(`preset-${name}`); carried.push(await pool()); }
check('total fluid is stored once, survives a reload and a link, and a reset clears it for every look', `${carried}` === '10,10,10,8.5,8.5' && kept === 1
  && !/poolHeight/.test(await run(STORED)), `${carried} ${kept}`);
// a link
await run('localStorage.clear()');
await open('?instant&time=12:34&preset=jelly');
r = await run(STATE);
await open('?instant&time=12:34');
const after = await run(STATE);
check('?preset=name chooses it, and it stays chosen', r.preset === 'jelly' && r.drag === 10 && r.vol === 200 && after.preset === 'jelly', JSON.stringify([r.preset, after.preset]));
for (const bad of ['?instant&preset=__proto__', '?instant&preset=nope', '?instant&preset=standard']) {
  await run('localStorage.clear()');
  await open(bad);
  r = await run(STATE);
  check(`unknown preset in the address ignored: ${bad.slice(16)}`, r.preset === 'smooth' && r.stored === null && r.conc === 1, JSON.stringify(r));
}
for (const name of ['toString', 'standard']) {
  await run(PUT({ 'ferrofluid.store': `{"preset":"${name}","user":{"honey":{"thickness":1e9},"nope":{"thickness":80}}}` }));
  await open('?instant&time=12:34');
  r = await run(STATE);
  await click('preset-honey');
  check(`bad stored preset ignored: ${name}`, r.preset === 'smooth' && r.drag === 22 && await run(`app.settings.get('drag')`) === 35, JSON.stringify(r));
}
// keyboard: real key presses on the focused button
const press = async (key, code, vk, text) => {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, text });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
};
await run(`app.settings.toggle(true); document.getElementById('preset-flow').focus()`);
await press('Enter', 'Enter', 13, '\r');
const entered = await run('app.settings.preset');
await run(`document.getElementById('preset-smooth').focus()`);
await press(' ', 'Space', 32, ' ');
const spaced = await run('app.settings.preset');
check('the looks work from the keyboard', entered === 'flow' && spaced === 'smooth', `${entered} ${spaced}`);
await shot('ui-presets.png');
await size(375, 812, true);
r = await run(`(async () => { await T.sleep(300); const s = document.getElementById('settings').getBoundingClientRect(), b = [...document.querySelectorAll('#settings .looks button')].map(x => x.getBoundingClientRect());
  return { inside: b.every(x => x.left >= s.left && x.right <= s.right && x.height >= 30), wide: document.documentElement.scrollWidth, over: [...document.querySelectorAll('#settings .looks span')].some(x => x.scrollWidth > x.clientWidth + 1) }; })()`);
check('375 px: the looks fit', r.inside && r.wide <= 375 && !r.over, JSON.stringify(r));
await shot('ui-phone-presets.png');
await size(1280, 720);
// the fluid follows: every look in turn on the standing clock, then a new time
await run(`localStorage.clear()`);
await open('?instant&time=12:34');
await run(`(async () => { for (const name of ['honey', 'smooth', 'jelly', 'flow', 'smooth', 'jelly']) { app.settings.choose(name); await T.warp(2); } app.setTime('20:08'); await T.warp(3); })()`);
r = await run(FORMED);
check('switching looks live keeps the clock going', r.formed === r.of && !r.stats.nan, `${r.formed}/${r.of}`);
// a weak fluid from the pool: the colon's two dots are evened out (slug.js)
await run(`localStorage.clear()`);
await open('?time=12:34&preset=smooth');
r = await run(`(async () => { await T.warp(30); const v = await app.solver.readVolumes(); return { top: v[2 * 19 + 9], bottom: v[4 * 19 + 9], evened: app.clock.stats.repairs.dots }; })()`);
check('weak fluid: neither colon dot is far too big', r.top > 90 && r.top < 450 && r.bottom > 90 && r.bottom < 450, JSON.stringify(r));
await run('localStorage.clear(); sessionStorage.clear()');
}

// Loading on a 2x display and coming to rest are not about speed: done beside the lanes.
async function qualityPrepare(E) {
  const { send, run, open, clean } = E;
  await clean();
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  await open('?instant&time=12:34');
  await run('app.settings.toggle(true)');
  // (at rest after at most 20 s of the app's time)
  E.rested = await run(`(async () => { await T.warp(20, () => app.quality.still); return app.quality.still; })()`);
}
const RES = `(() => { const c = document.getElementById('view'); return { ...app.quality, canvas: c.width, pressed: [...document.querySelectorAll('[id^=quality-]')].filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.id), text: document.getElementById('resolution').textContent }; })()`;
async function quality(E) {
  const { send, run, size, shot, check, open, clean, loaded, reloaded, problems, key } = E;
  let r;
await run('T.sleep(1200)');
r = await run(RES);
check('auto on a 2x display: the canvas has the full resolution, and a still picture is rendered at it', E.rested && r.mode === 'auto' && r.canvas === 2880 && r.width === 2880 && `${r.pressed}` === 'quality-auto' && /2880 . 1800 \(2\.00.\), refined/.test(r.text), JSON.stringify(r));
r = await run(`(async () => { app.setTime('20:08'); await T.sleep(1500); return { still: app.quality.still, width: app.quality.width, scale: app.quality.scale }; })()`);
check('a change of time ends the refinement; auto never goes under 1.5x while keeping up', !r.still && r.width >= 2159 && r.scale >= 0.74, JSON.stringify(r));
await run(`document.getElementById('quality-max').click()`);
await run('T.sleep(1500)');
r = await run(RES);
check('Maximum keeps the full resolution while things move', r.mode === 'max' && r.width === 2880 && r.quality === 2 && `${r.pressed}` === 'quality-max', JSON.stringify(r));
}

// what is chosen and stored: not about speed, so beside the lanes
async function qualityChoice(E) {
  const { send, run, check, open, clean } = E;
  let r;
  await clean();
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  await open('?instant&time=12:34');
await run(`app.settings.toggle(false); document.getElementById('settingsBtn').click(); document.getElementById('quality-high').click()`);
await open('?instant&time=12:34');
r = await run(RES);
check('the quality choice persists; High never lowers the resolution', r.mode === 'high' && r.scale === 1 && `${r.pressed}` === 'quality-high', JSON.stringify(r));
r = await run(`(async () => { window.__every = 1; await T.warp(2.5); const y = app.goal.yaw; T.drag([200, 120], [260, 120]); await T.sleep(100); return { still: app.quality.still }; })()`);
check('turning the view ends the refinement', !r.still, JSON.stringify(r));
await run(`localStorage.setItem('ferrofluid.quality', 'ultra')`);
await open('?instant&time=12:34');
r = await run('app.quality.mode');
check('bad stored quality ignored', r === 'auto', r);
await run('localStorage.clear(); sessionStorage.clear()');
}

async function phone(E) {
  const { send, run, size, shot, check, open, clean, loaded, reloaded, problems, key } = E;
  let r;
  await clean();
await size(375, 812, true);
await open('?instant&time=12:34');
await run(`(async () => { await T.pass(2); app.settings.toggle(true); await T.sleep(800); })()`);
r = await run(`(() => { const a = document.getElementById('settings').getBoundingClientRect(), b = document.getElementById('panel').getBoundingClientRect();
  const rows = document.querySelector('#settings .rows'); return { bottom: a.bottom, bar: b.top, left: a.left, right: a.right, scrolls: rows.scrollHeight > rows.clientHeight, rows: rows.clientHeight, wide: document.documentElement.scrollWidth }; })()`);
check('375 px: panel clear of the toolbar, scrolls, fits', r.bottom <= r.bar && r.left >= 0 && r.right <= 375 && r.scrolls && r.rows > 200 && r.wide <= 375, JSON.stringify(r));
await shot('ui-phone-settings.png');
await run(`app.settings.toggle(false); app.setMode('freeform')`);
await run('T.pass(1.2)');
await shot('ui-phone-freeform.png');
}

async function demos(E) {
  const { send, run, size, shot, check, open, clean, loaded, reloaded, problems, key } = E;
  let r;
  await clean();
await size(375, 812, true);
await open('?instant&time=12:34');
await run('app.settings.toggle(true)');
check('the settings link to the demos', await run(`document.getElementById('demosLink').getAttribute('href') === 'demos.html'`));
await run(`localStorage.setItem('ferrofluid.tank', '{"depth":6,"grid":"25x12"}')`);
await size(1280, 720);
await run('window.stale = true');
await send('Page.navigate', { url: new URL('demos.html', URL0 + 'x').href });
await loaded('!!(window.demos && demos.ready)');
await run('window.__every = 1');       // (the demos' checks count frames)
// (the demos' time, fast-forwarded: at most 60 s of it)
const until = code => run(`(async () => { const ok = () => { try { return !!(${code}); } catch { return false; } }; await __warp(60, ok); return ok(); })()`);
const text = () => run(`document.getElementById('readouts').innerText.replace(/\\n/g, ' ')`);
const tab = id => run(`document.querySelector('#tabs [data-id=${id}]').click()`);
const press = sel => run(`document.querySelector(${JSON.stringify(sel)}).click()`);
check('demos open in the standard tank, on the film, with a link back', await run(`(async () => { const c = await import('./src/config.js'); return c.GRID === '19x9' && c.DEPTH === 10 && demos.scene === 'film' && document.getElementById('back').getAttribute('href') === './'; })()`));
await until('demos.t > 4');
// (the readouts follow on a timer of their own, so give them real time too)
const reads = async re => { for (let i = 0; i < 100; i++) { if (re.test(await text())) return true; await sleep(50); } return false; };
await reads(/AWAKE ([0-3]?\d) /);
r = await text(); await press('#controls .toggle'); await reads(/100 %/); const r2 = await text();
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
}

// ---------------------------------------------------------------- frame rates
// Each is prepared beside the other blocks, then measured with nothing else running.
const panelRate = {
  async prepare({ open, clean, size }) {
    await size(1280, 720); await clean(); await open('?instant&time=12:34');
  },
  async measure({ run, shot, check, key }) {
    let r;
// (5 s of real time, for both: the idle timer is 3.5 s, and the frame rate has to have settled)
r = await run(`(async () => { ${key('p')}; const a = app.settings.open; ${key('Escape')}; const b = app.settings.open; ${key('p')};
  await T.sleep(5000); const idle = document.body.classList.contains('idle'); return { a, b, idle, fps: app.fps(), q: app.quality }; })()`);
check('P opens, Esc closes, no auto-hide while open', r.a && !r.b && !r.idle, JSON.stringify({ a: r.a, b: r.b, idle: r.idle }));
check('frame rate with the panel open', r.fps > 55, `${r.fps.toFixed(1)} fps, quality level ${r.q.level}`);
await shot('ui-settings.png');
  },
};
const speedRate = {
  async prepare({ open, clean, size, run }) {
    await size(1280, 720); await clean(); await open('?instant&time=12:34');
    await run(`(async () => { app.setMode('freeform'); app.settings.set('poolHeight', 10); document.getElementById('refill').click(); await T.pass(0.3);
      app.setMode('clock'); app.settings.reset(); await T.warp(9); })()`);
  },
  async measure({ run, check }) {
    let r;
r = await run(`(async () => { app.settings.set('timeScale', app.settings.specs.timeScale.max); await T.sleep(8000);
  const f = app.fps(), q = app.quality.level; app.settings.reset(); return { f, q }; })()`);
check('frame rate at the highest time speed', r.f > 55, `${r.f.toFixed(1)} fps, quality level ${r.q}`);
  },
};
const fieldRate = {
  async prepare({ open, clean, size, run }) {
    await size(1280, 720); await clean(); await open('?instant&time=12:34');
    await run(`document.getElementById('field').click()`);
    await open('?instant&time=12:34');
  },
  async measure({ run, shot, check }) {
    let r;
r = await run(`(async () => { app.setMode('freeform'); app.coils[60] = 1; document.getElementById('hand').click(); app.xray = 0.7;
  await T.sleep(800); const s = await app.solver.stats(); document.getElementById('hand').click(); return { nan: s.nan, fps: app.fps() }; })()`);
check('field view in freeform with X-ray and hand magnet', !r.nan && r.fps > 50, JSON.stringify(r));
await shot('ui-field.png');
  },
};

// ---------------------------------------------------------------- running them
// Each block runs in a page of its own (a browser context: its own storage). Those that do not depend on the frame rate run
// side by side, in lanes; then, with every other page closed or stopped, the frame rate checks and the render quality.
const LANES = [
  [['settings', settings], ['settings', phone], ['field', field]],
  [['settings', saved], ['settings', presets]],
  [['tank', tank]],
  [['freeform', freeform], ['quality', qualityChoice]],
  [['settings', magnets], ['mouse', mouse]],
  [['demos', demos]],
];
// (side by side, each app gets one frame in sixty: 1 a second, so that they do not take the GPU from one another)
const BESIDE = 60;
const ALONE = [['settings', panelRate], ['settings', speedRate], ['field', fieldRate], ['quality', { prepare: qualityPrepare, measure: quality }]];
const alone = [];
const started = Date.now(), took = what => { if (times) console.log(`     ${what}: done at ${((Date.now() - started) / 1000).toFixed(1)} s`); };

await Promise.all([
  ...LANES.map(async lane => {
    for (const [group, block] of lane) if (wanted(group)) {
      const E = await newEnv(block.name, BESIDE);
      await guard(E, () => block(E));
      await E.close();
      took(block.name);
    }
  }),
  (async () => {
    for (const [group, t] of ALONE) if (wanted(group)) {
      const E = await newEnv(t.measure.name || group);
      await guard(E, async () => { await t.prepare?.(E); await E.run('window.__pause?.()'); });
      alone.push([E, t]);
      took('prepared ' + E.label);
    }
  })(),
]);
for (const [E, t] of alone) {
  await guard(E, async () => { await E.run('window.__resume?.()'); await t.measure(E); });
  await E.close();
  took(E.label);
}

const ok = everything.length === 0;
if (!ok) failures++;
console.log(`${ok ? 'ok  ' : 'FAIL'} no console errors or warnings ${everything.slice(0, 5).join(' | ')}`);
console.log(failures ? `${failures} FAILED` : 'all ui checks passed');
finish();
