// The harness's way to the browser: takes the daemon's lock (starting the daemon if need be). Ending the process, in any
// way, gives the lock back.
import net from 'node:net'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
import { connectCDP } from './cdp.mjs';

export const SOCKET = process.env.FERRO_SOCKET || path.join(os.tmpdir(), `ferro-harness-${process.getuid?.() ?? 0}.sock`);
export const PIDFILE = SOCKET + '.pid';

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

export async function connect(who = path.basename(process.argv[1] ?? 'job')) {
  let socket = null;
  for (let attempt = 0; !socket; attempt++) {
    socket = await open().catch(() => null);
    if (socket) break;
    if (attempt % 50 === 0) spawn(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), 'daemon.mjs')], { detached: true, stdio: 'ignore' }).unref();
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
  return { ...cdp, close: () => socket.end() };
}
