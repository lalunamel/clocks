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
    return { still, moving: app.drawn - b, error: app.renderer.gl.getError() };
  })()`;
  const out = execFileSync(process.execPath, [path.join(here, 'shot.mjs'), `http://localhost:${port}/?time=10:00:02`,
    '--until', 'window.app', '--eval', probe, '--out', path.join(here, '../out/smoke.png'), '--timeout', '60000']).toString();
  console.log(out.trim());
  const r = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
  if (/\[(error|EXCEPTION)\]/.test(out)) failed = console.log('FAIL: console errors') ?? 1;
  if (r.error !== 0) failed = console.log('FAIL: WebGL error', r.error) ?? 1;
  if (r.still !== 0) failed = console.log(`FAIL: ${r.still} redraws while nothing moved`) ?? 1;
  if (r.moving < 60) failed = console.log(`FAIL: only ${r.moving} frames in 3 s of dancing`) ?? 1;
  console.log(failed ? 'smoke: FAILED' : 'smoke: ok');
} finally { server.kill(); }
process.exit(failed);
