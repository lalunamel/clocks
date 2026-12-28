// Minimal Chrome DevTools Protocol layer (no dependencies). Chrome is driven over --remote-debugging-pipe, so it exits by
// itself when the process holding the pipe dies, however it dies (crash, kill -9, Ctrl-C).
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';

export const CHROME = process.env.FERRO_CHROME || (process.platform === 'win32' ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
const FLAGS = ['--headless=new', '--enable-unsafe-webgpu', '--enable-features=WebGPU', '--enable-webgpu-developer-features', '--no-first-run',
  '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--remote-debugging-pipe'];

// more Chrome flags, from the environment (dev/README.md, "On a Windows PC"); read when a browser is started
const EXTRA = (process.env.FERRO_FLAGS ?? '').split(' ').filter(Boolean);

/** A headless Chrome as a transport: {send(json), onmessage(json), onclose(), kill(), pid}. */
export function launchChrome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ferro-chrome-'));
  const c = spawn(CHROME, [...FLAGS, ...EXTRA, '--user-data-dir=' + dir, '--window-size=1280,720', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const clean = () => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch {} };
  let buf = [];
  const t = {
    pid: c.pid, dir,
    send: s => c.stdio[3].write(s + '\0'),
    onmessage: () => {}, onclose: () => {},
    kill: () => new Promise(r => {
      if (c.exitCode !== null || c.signalCode !== null) { clean(); return r(); }
      const hard = setTimeout(() => c.kill('SIGKILL'), 3000);
      c.once('exit', () => { clearTimeout(hard); setTimeout(() => { clean(); r(); }, 200); });
      c.kill();
    }),
  };
  c.stdio[4].on('data', d => {
    let a = 0, z;
    while ((z = d.indexOf(0, a)) >= 0) { buf.push(d.subarray(a, z)); const s = Buffer.concat(buf).toString(); buf = []; a = z + 1; t.onmessage(s); }
    if (a < d.length) buf.push(d.subarray(a));
  });
  for (const s of [c.stdio[3], c.stdio[4]]) s.on('error', () => {});
  c.on('exit', () => t.onclose());
  return t;
}

/** Requests, replies and events (with flattened sessions) over a transport. */
export function connectCDP(t) {
  let id = Math.floor(Math.random() * 1e8);
  const pending = new Map(), listeners = new Set();
  let closed = false;
  t.onmessage = s => {
    const m = JSON.parse(s);
    if (m.id !== undefined) { pending.get(m.id)?.(m); pending.delete(m.id); }
    else for (const l of listeners) l(m);
  };
  t.onclose = () => { closed = true; for (const r of pending.values()) r({ error: { message: 'browser connection closed' } }); pending.clear(); };
  const send = (method, params = {}, sessionId) => new Promise(r => {
    if (closed) return r({ error: { message: 'browser connection closed' } });
    pending.set(++id, r); t.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const call = async (method, params, sessionId) => {
    const r = await send(method, params, sessionId);
    if (r.error) throw new Error(`${method}: ${r.error.message}`);
    return r.result;
  };

  /** A page in a fresh browser context (own storage). init: scripts run before the page's own. */
  async function newPage({ width = 1280, height = 720, init = [] } = {}) {
    const { browserContextId } = await call('Target.createBrowserContext', { disposeOnDetach: false });
    const { targetId } = await call('Target.createTarget', { url: 'about:blank', browserContextId, width, height, newWindow: true });
    const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
    const problems = [], logs = [];
    const events = new Set();
    const listen = m => {
      if (m.sessionId !== sessionId) return;
      if (m.method === 'Runtime.consoleAPICalled') {
        const text = m.params.args.map(a => a.value ?? a.description ?? '').join(' ');
        logs.push(text);
        if (['error', 'warning'].includes(m.params.type)) problems.push(text);
      }
      if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') problems.push(m.params.entry.text);
      for (const f of events) f(m);
    };
    listeners.add(listen);
    const S = (method, params = {}) => send(method, params, sessionId);
    const C = (method, params) => call(method, params, sessionId);
    await C('Runtime.enable'); await C('Log.enable'); await C('Page.enable');
    await C('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    for (const source of init) await C('Page.addScriptToEvaluateOnNewDocument', { source });
    const page = {
      send: S, call: C, problems, logs, events,
      async eval(expression) {
        const r = await C('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        return r.result.value;
      },
      async goto(url) { await C('Page.navigate', { url }); },
      async until(expression, timeout = 60000) {
        const t0 = Date.now();
        for (;;) {
          if (await page.eval(`!!(${expression})`).catch(() => false)) return;
          if (Date.now() - t0 > timeout) throw new Error(`timeout waiting for ${expression}; ${problems.slice(0, 3).join(' | ')}`);
          await new Promise(r => setTimeout(r, 50));
        }
      },
      async close() { listeners.delete(listen); await send('Target.disposeBrowserContext', { browserContextId }); },
    };
    return page;
  }
  return { send, call, newPage };
}
