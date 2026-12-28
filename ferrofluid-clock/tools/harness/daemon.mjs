// Keeps one headless Chrome for every job on this machine, and lets one job at a time use it.
//   node tools/harness/daemon.mjs [status|stop]      (started by the harness when needed; exits after 10 idle minutes)
// A client connects to a socket, sends {"cmd":"lock"}, waits for {"granted":true} and then speaks DevTools protocol, one
// message per line. The lock is the connection: when it closes, however the client ended, the job's pages are thrown away.
import net from 'node:net'; import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { launchChrome } from './cdp.mjs';
import { SOCKET, PIDFILE, lines } from './daemon-client.mjs';

const WINDOWS = process.platform === 'win32';
const IDLE = +(process.env.FERRO_IDLE_S || 600) * 1000;
let chrome = null, holder = null, idle = null, inode = 0, stopping = false;
const queue = [];
let own = 2e9;                      // ids of the daemon's own requests
const waiting = new Map();

function browser() {
  if (chrome) return chrome;
  const mine = chrome = launchChrome();
  chrome.onmessage = s => {
    const m = /^\{"id":(\d+)/.exec(s);
    if (m && +m[1] >= 2e9) { waiting.get(+m[1])?.(JSON.parse(s)); waiting.delete(+m[1]); return; }
    holder?.socket.write(s + '\n');
  };
  chrome.onclose = () => { if (!stopping && chrome === mine) stop(1); };
  return chrome;
}
const ask = (method, params = {}) => new Promise(r => { const id = ++own; waiting.set(id, r); chrome.send(JSON.stringify({ id, method, params })); setTimeout(() => r({}), 5000); });

async function sweep() {
  if (!chrome) return;
  const r = await ask('Target.getBrowserContexts');
  for (const browserContextId of r.result?.browserContextIds ?? []) await ask('Target.disposeBrowserContext', { browserContextId });
}

let busy = false;
async function next() {
  if (busy || holder || stopping) return;
  clearTimeout(idle);
  const c = queue.shift();
  if (!c) { idle = setTimeout(() => stop(0), IDLE); return; }
  busy = true;
  browser();
  await sweep();
  busy = false;
  if (c.socket.destroyed) return next();
  holder = c; holder.since = Date.now();
  c.socket.write('{"granted":true}\n');
}

async function stop(code) {
  if (stopping) return;
  stopping = true;
  server.close();
  try { if (WINDOWS) fs.rmSync(PIDFILE, { force: true }); else if (fs.statSync(SOCKET).ino === inode) { fs.rmSync(SOCKET, { force: true }); fs.rmSync(PIDFILE, { force: true }); } } catch {}
  holder?.socket.destroy(); for (const c of queue) c.socket.destroy();
  if (chrome) await chrome.kill();
  process.exit(code);
}

const server = net.createServer(socket => {
  const c = { socket, who: '' };
  socket.on('error', () => {});
  socket.on('data', lines(s => {
    if (holder === c) {
      // the job found the browser's GPU unusable: the next one gets a new browser
      if (s === '{"cmd":"discard"}') c.discard = true; else chrome.send(s);
      return;
    }
    let m; try { m = JSON.parse(s); } catch { return socket.destroy(); }
    if (m.cmd === 'lock') { c.who = `${m.who} (pid ${m.pid})`; queue.push(c); next(); }
    else if (m.cmd === 'status') socket.end(JSON.stringify({ pid: process.pid, chrome: chrome?.pid ?? null, holder: holder ? `${holder.who}, ${((Date.now() - holder.since) / 1000).toFixed(0)} s` : null, waiting: queue.map(q => q.who) }) + '\n');
    else if (m.cmd === 'stop') { socket.end('{"stopping":true}\n'); stop(0); }
  }));
  socket.on('close', async () => {
    const q = queue.indexOf(c);
    if (q >= 0) queue.splice(q, 1);
    if (holder !== c) return;
    holder = null; busy = true;
    if (c.discard && chrome) { const old = chrome; chrome = null; await old.kill(); } else await sweep();
    busy = false; next();
  });
});

async function main() {
  const cmd = process.argv[2];
  if (cmd === 'status' || cmd === 'stop') {
    const s = net.connect(SOCKET);
    s.on('error', () => { console.log('not running'); process.exit(0); });
    s.on('connect', () => s.write(JSON.stringify({ cmd }) + '\n'));
    s.pipe(process.stdout);
    return;
  }
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => stop(0));
  process.on('uncaughtException', e => { console.error(e); stop(1); });
  const listen = () => new Promise((res, rej) => { server.once('error', rej); server.listen(SOCKET, () => { server.removeAllListeners('error'); res(); }); });
  try { await listen(); } catch (e) {
    if (e.code !== 'EADDRINUSE') throw e;
    // another daemon, or the socket of one that was killed
    const alive = await new Promise(r => { const s = net.connect(SOCKET, () => { s.destroy(); r(true); }); s.on('error', () => r(false)); });
    if (alive) process.exit(0);
    fs.rmSync(SOCKET, { force: true });
    await listen();
  }
  fs.writeFileSync(PIDFILE, String(process.pid));
  if (!WINDOWS) watch();
  idle = setTimeout(() => stop(0), IDLE);
}
function watch() {
  inode = fs.statSync(SOCKET).ino;
  // (someone removed or replaced the socket: nobody can reach this one any more)
  setInterval(() => { let now = 0; try { now = fs.statSync(SOCKET).ino; } catch {} if (now !== inode && !holder) stop(0); }, 5000);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
