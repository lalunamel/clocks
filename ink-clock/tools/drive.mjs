// Headless Chrome driver for checks, no dependencies.
// node tools/drive.mjs script.mjs [--size 1440x900]
// The script exports default async ({ page, shot, ev, sleep, log }) => {}.
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
const a = process.argv.slice(2), o = (k, d) => { const i = a.indexOf('--' + k); return i < 0 ? d : a[i + 1]; };
const [W, H] = o('size', '1440x900').split('x').map(Number), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-shot-'));
const c = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--enable-unsafe-webgpu', '--enable-features=WebGPU', '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + dir, `--window-size=${W},${H}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const done = code => { c.kill(); setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} process.exit(code); }, 300); };
setTimeout(() => { console.error('TIMEOUT'); done(2); }, +o('timeout', 110000));
const port = await new Promise(r => { let s = ''; c.stderr.on('data', d => { s += d; const m = s.match(/ws:\/\/127\.0\.0\.1:(\d+)/); if (m) r(m[1]); }); });
const t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.type === 'page');
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let id = 0; const P = new Map(); let problems = 0;
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { P.get(m.id)?.(m); P.delete(m.id); }
  else if (m.method === 'Runtime.consoleAPICalled') { if (m.params.type === 'error' || m.params.type === 'warning') problems++; console.log(`[${m.params.type}]`, ...m.params.args.map(x => x.value ?? x.description ?? '')); }
  else if (m.method === 'Runtime.exceptionThrown') { problems++; console.log('[EXCEPTION]', m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); }
  else if (m.method === 'Log.entryAdded') { if (m.params.entry.level !== 'verbose') { problems++; console.log('[log]', m.params.entry.level, m.params.entry.text); } } };
const S = (method, params = {}) => new Promise(r => { P.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const ev = async x => { const r = await S('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
await S('Runtime.enable'); await S('Log.enable'); await S('Page.enable');
await S('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
const page = async (url = 'http://localhost:8190/?manual') => { await S('Page.navigate', { url }); for (let i = 0; i < 200; i++) { await sleep(100); if (await ev('!!window.__ink').catch(() => false)) return; } throw new Error('page did not start'); };
const shot = async (file, scale = 1) => { const r = await S('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: W, height: H, scale } }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
try { await (await import(pathToFileURL(path.resolve(a[0])))).default({ page, shot, ev, sleep, log: console.log }); console.log('console problems:', problems); done(0); }
catch (e) { console.error(e); done(1); }
