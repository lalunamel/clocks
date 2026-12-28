// Loads the page in headless Chrome on a private server: it must draw, move when it should, and stay still when it should.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), port = 8900 + process.pid % 100;
if (!fs.existsSync('/Applications/Google Chrome.app')) { console.log('smoke: no Chrome here, skipped'); process.exit(0); }
fs.mkdirSync(path.join(here, '../out'), { recursive: true });
const server = spawn(process.execPath, [path.join(here, 'serve.mjs'), port], { stdio: 'ignore' });
let failed = 0;
try {
  await new Promise(r => setTimeout(r, 500));
  const probe = `(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    await sleep(6000);                       // the opening move is over
    const a = app.drawn; await sleep(2500);
    const still = app.drawn - a;
    document.querySelector('nav button:not([data-k])').click();
    const b = app.drawn; await sleep(3000);
    const moving = app.drawn - b;
    // mid-dance: hide the tab, show it again, then set the wall clock an hour ahead; no hand may jump
    let jump = 0, last = app.shown, on = true;
    const watch = () => { const now = app.shown; now.forEach((a, i) => jump = Math.max(jump, Math.abs(a - last[i]))); last = now; if (on) requestAnimationFrame(watch); };
    requestAnimationFrame(watch);
    let hidden = false;
    Object.defineProperty(document, 'hidden', { get: () => hidden, configurable: true });
    const see = h => { hidden = h; document.dispatchEvent(new Event('visibilitychange')); };
    see(true); await sleep(2500); see(false); await sleep(2500);
    const real = Date.now; Date.now = () => real() + 3600e3; await sleep(2500);
    on = false; Date.now = real;
    // a frame drawn in a later task must still have the wall around the dials
    app.still(0); await sleep(200); app.still(1);
    const wall = new Uint8Array(4), gl = app.renderer.gl;
    gl.readPixels(20, 20, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, wall);
    return { still, moving, wall: wall[0], jump: +jump.toFixed(2), error: app.renderer.gl.getError() };
  })()`;
  const out = execFileSync(process.execPath, [path.join(here, 'shot.mjs'), `http://localhost:${port}/?time=10:00:02`,
    '--until', 'window.app', '--eval', probe, '--out', path.join(here, '../out/smoke.png'), '--timeout', '60000']).toString();
  console.log(out.trim());
  const r = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
  if (/\[(error|EXCEPTION)\]/.test(out)) failed = console.log('FAIL: console errors') ?? 1;
  if (r.error !== 0) failed = console.log('FAIL: WebGL error', r.error) ?? 1;
  if (r.still !== 0) failed = console.log(`FAIL: ${r.still} redraws while nothing moved`) ?? 1;
  if (r.moving < 60) failed = console.log(`FAIL: only ${r.moving} frames in 3 s of dancing`) ?? 1;
  if (r.jump > 8) failed = console.log(`FAIL: a hand jumped ${r.jump} degrees in one frame`) ?? 1;
  if (r.wall < 180) failed = console.log(`FAIL: wall level ${r.wall} after a partial redraw`) ?? 1;
  console.log(failed ? 'smoke: FAILED' : 'smoke: ok');
} finally { server.kill(); }
process.exit(failed);
