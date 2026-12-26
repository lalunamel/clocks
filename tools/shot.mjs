// Headless Chrome + WebGPU driver, no dependencies (raw CDP).
// node tools/shot.mjs <url> [--out f.png] [--wait ms] [--until 'js expr'] [--eval 'js expr'] [--size 1280x720] [--timeout ms]
// order: load -> until true -> wait -> eval (awaited, printed as JSON) -> screenshot. Console output is printed.
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const a = process.argv.slice(2), url = a[0], o = (k, d) => { const i = a.indexOf('--' + k); return i < 0 ? d : a[i + 1]; };
const [W, H] = o('size', '1280x720').split('x').map(Number), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shot-'));
const c = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--enable-unsafe-webgpu', '--enable-features=WebGPU', '--enable-webgpu-developer-features', '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + dir, `--window-size=${W},${H}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const done = code => { c.kill(); setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} process.exit(code); }, 300); };
setTimeout(() => { console.error('TIMEOUT'); done(2); }, +o('timeout', 60000));
const ws0 = await new Promise(r => { let s = ''; c.stderr.on('data', d => { s += d; const m = s.match(/ws:\/\/127\.0\.0\.1:(\d+)/); if (m) r(m[1]); }); });
const t = (await (await fetch(`http://127.0.0.1:${ws0}/json`)).json()).find(x => x.type === 'page');
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let id = 0; const P = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { P.get(m.id)?.(m); P.delete(m.id); }
  else if (m.method === 'Runtime.consoleAPICalled') console.log(`[${m.params.type}]`, ...m.params.args.map(x => x.value ?? x.description ?? ''));
  else if (m.method === 'Runtime.exceptionThrown') console.log('[EXCEPTION]', m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  else if (m.method === 'Log.entryAdded') console.log('[log]', m.params.entry.text); };
const S = (method, params = {}) => new Promise(r => { P.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const ev = async x => { const r = await S('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true }); return r.result?.exceptionDetails ? { error: r.result.exceptionDetails.exception?.description } : r.result?.result?.value; };
const sl = ms => new Promise(r => setTimeout(r, ms));
await S('Runtime.enable'); await S('Log.enable'); await S('Page.enable');
await S('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
await S('Page.navigate', { url }); await sl(500);
if (o('until')) while ((await ev(`!!(${o('until')})`)) !== true) await sl(100);
await sl(+o('wait', 500));
if (o('eval')) console.log(JSON.stringify(await ev(o('eval')), null, 1));
if (o('out')) { const r = await S('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(o('out'), Buffer.from(r.result.data, 'base64')); console.log('wrote', o('out')); }
done(0);
