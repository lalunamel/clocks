// Jobs side by side, each with a browser of its own: node dev/par.mjs jobs.txt [at once]
// A line of the file: label|script|arg|arg...  ; output in dev/out/par/<label>.txt
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn } from 'node:child_process';
const [file, n = '4'] = process.argv.slice(2);
const jobs = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(l => l.trim()).map(l => l.split('|'));
fs.mkdirSync('dev/out/par', { recursive: true });
const t0 = Date.now();
let next = 0;
const run = async slot => {
  while (next < jobs.length) {
    const [label, script, ...args] = jobs[next++];
    const sock = process.platform === 'win32' ? `\\\\.\\pipe\\ferro-par${slot}` : path.join(os.tmpdir(), `ferro-par${slot}.sock`);
    const out = fs.openSync(`dev/out/par/${label}.txt`, 'w');
    await new Promise(res => spawn(process.execPath, [script, ...args], { stdio: ['ignore', out, out], env: { ...process.env, FERRO_SOCKET: sock, FERRO_IDLE_S: '5' } }).on('close', res));
    fs.closeSync(out);
    console.log(`${label} done at ${Math.round((Date.now() - t0) / 1000)} s`);
  }
};
await Promise.all(Array.from({ length: +n }, (_, i) => run(i)));
