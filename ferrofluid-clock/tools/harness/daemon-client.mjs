// The harness's way to the browser: takes the daemon's lock (starting the daemon if need be). Ending the process, in any
// way, gives the lock back.
import net from 'node:net'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
import { connectCDP } from './cdp.mjs';

const WINDOWS = process.platform === 'win32';      // (named pipes there: not files)
export const SOCKET = process.env.FERRO_SOCKET || (WINDOWS ? `\\\\.\\pipe\\ferro-harness-${os.userInfo().username}` : path.join(os.tmpdir(), `ferro-harness-${process.getuid?.() ?? 0}.sock`));
export const PIDFILE = WINDOWS ? path.join(os.tmpdir(), 'ferro-harness.pid') : SOCKET + '.pid';

/** data handler calling f once per newline-terminated message */
export function lines(f) {
  let parts = [];
  return d => {
    let a = 0, z;
    while ((z = d.indexOf(10, a)) >= 0) { parts.push(d.subarray(a, z)); const s = Buffer.concat(parts).toString(); parts = []; a = z + 1; if (s) f(s); }
    if (a < d.length) parts.push(d.subarray(a));
  };
}

const open = () => new Promise((res, rej) => { const s = net.connect(SOCKET, () => { s.removeAllListeners('error'); res(s); }); s.once('error', rej); });

async function lock(who = path.basename(process.argv[1] ?? 'job')) {
  let socket = null;
  for (let attempt = 0; !socket; attempt++) {
    socket = await open().catch(() => null);
    if (socket) break;
    if (attempt % 50 === 0) spawn(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), 'daemon.mjs')], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    if (attempt > 150) throw new Error('the harness daemon does not start: try node tools/harness/daemon.mjs in a terminal');
    await new Promise(r => setTimeout(r, 100));
  }
  const transport = { send: s => socket.write(s + '\n'), onmessage: () => {}, onclose: () => {} };
  let granted;
  const wait = new Promise((r, rej) => {
    granted = r;
    socket.once('close', () => rej(new Error('the harness daemon went away')));
  });
  socket.on('error', () => {});
  socket.on('data', lines(s => { if (s === '{"granted":true}') granted(); else transport.onmessage(s); }));
  socket.on('close', () => transport.onclose());
  socket.write(JSON.stringify({ cmd: 'lock', who, pid: process.pid }) + '\n');
  const note = setTimeout(() => console.error('waiting for another GPU job to finish (node tools/harness/daemon.mjs status)'), 1500);
  await wait;
  clearTimeout(note);
  const cdp = connectCDP(transport);
  /** discard: this browser is broken, have the daemon start another for the next job */
  return { ...cdp, close: ({ discard = false } = {}) => socket.end(discard ? '{"cmd":"discard"}\n' : undefined) };
}

/** Can this browser still compute on the GPU? (Once its GPU process has failed a browser may never recover.) */
async function healthy(cdp) {
  const check = async () => {
    const page = await cdp.newPage();
    await page.goto('chrome://version');       // a secure page that needs no server
    await page.until('location.protocol === "chrome:"', 5000);
    const ok = await page.eval(`(async () => {
      let a = null;      // (a browser that has just started may not have found the GPU yet)
      for (let n = 0; n < 20 && !(a = await navigator.gpu?.requestAdapter()); n++) await new Promise(r => setTimeout(r, 250));
      if (!a) return false;
      const d = await a.requestDevice(), b = d.createBuffer({ size: 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      d.queue.submit([]); await b.mapAsync(GPUMapMode.READ); d.destroy(); return true;
    })()`);
    await page.close();
    return ok;
  };
  let timer;
  const late = new Promise(r => { timer = setTimeout(r, 15000, false); });
  return Promise.race([check().catch(() => false), late]).finally(() => clearTimeout(timer));     // (or the job would linger)
}

/** The lock and a working browser. */
export async function connect(who = path.basename(process.argv[1] ?? 'job')) {
  for (let attempt = 0; ; attempt++) {
    const cdp = await lock(who);
    if (await healthy(cdp)) return cdp;
    cdp.close({ discard: true });
    if (attempt >= 1) throw new Error('headless Chrome cannot use the GPU, even freshly started');
    console.error('the shared browser cannot use the GPU: starting another');
  }
}
