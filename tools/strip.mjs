// Frame strips from headless Chrome (raw CDP, no dependencies). The page must be served and offer clock.advance(s).
// node tools/strip.mjs <url> <out-prefix> <t1,t2,...> [WxH] ['js to run after']   times are seconds of clock time
// DPR=2 in the environment gives a Retina screen.
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const [url, prefix, times, size = '1440x900', after] = process.argv.slice(2);
const [W, H] = size.split('x').map(Number), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rain-shot-'));
const c = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--use-angle=metal', '--enable-gpu', '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + dir, `--window-size=${W},${H}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const done = code => { c.kill(); setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} process.exit(code); }, 300); };
setTimeout(() => { console.error('TIMEOUT'); done(2); }, +(process.env.TIMEOUT || 110000));
const port = await new Promise(r => { let s = ''; c.stderr.on('data', d => { s += d; const m = s.match(/ws:\/\/127\.0\.0\.1:(\d+)/); if (m) r(m[1]); }); });
const tab = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.type === 'page');
const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let id = 0; const P = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { P.get(m.id)?.(m); P.delete(m.id); }
  else if (m.method === 'Runtime.consoleAPICalled') console.log(`[${m.params.type}]`, ...m.params.args.map(x => x.value ?? x.description ?? ''));
  else if (m.method === 'Runtime.exceptionThrown') console.log('[EXCEPTION]', m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  else if (m.method === 'Log.entryAdded') console.log('[log]', m.params.entry.text); };
const S = (method, params = {}) => new Promise(r => { P.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const ev = async x => { const r = await S('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true }); return r.result?.exceptionDetails ? { error: r.result.exceptionDetails.exception?.description } : r.result?.result?.value; };
const sl = ms => new Promise(r => setTimeout(r, ms));
await S('Runtime.enable'); await S('Log.enable'); await S('Page.enable');
await S('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: +(process.env.DPR || 1), mobile: false });
await S('Page.navigate', { url }); await sl(600);
for (let i = 0; i < 100 && (await ev('!!window.clock')) !== true; i++) await sl(100);
let at = 0;
for (const t of times.split(',').map(Number)) {
  console.log(JSON.stringify(await ev(`clock.advance(${t - at})`))); at = t;
  const r = await S('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(`${prefix}-${t}.png`, Buffer.from(r.result.data, 'base64'));
}
if (after) console.log(JSON.stringify(await ev(after)));
done(0);
