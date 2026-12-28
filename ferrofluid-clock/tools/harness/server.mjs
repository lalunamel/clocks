// Static server for one checkout, on a free port in 8900-8999, plus PUT /__snap/<name> into its snapshot folder.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wgsl': 'text/plain', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
export async function serve(root, snapDir) {
  const server = http.createServer((q, r) => {
    const p = decodeURIComponent(new URL(q.url, 'http://x').pathname);
    if (p.startsWith('/__snap/')) {
      const f = path.join(snapDir, path.basename(p));
      if (q.method === 'PUT') {
        fs.mkdirSync(snapDir, { recursive: true });
        const tmp = `${f}.${process.pid}.tmp`, out = fs.createWriteStream(tmp);
        q.pipe(out).on('finish', () => { fs.renameSync(tmp, f); r.writeHead(200).end(); });
      } else fs.createReadStream(f).on('error', () => r.writeHead(404).end()).pipe(r);
      return;
    }
    const f = path.join(root, p.endsWith('/') ? p + 'index.html' : p);
    if (!f.startsWith(root + path.sep)) { r.writeHead(403).end(); return; }
    fs.readFile(f, (err, b) => err ? r.writeHead(404).end('not found') : r.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(b));
  });
  const first = 8900 + Math.floor(Math.random() * 100);
  for (let k = 0; k < 100; k++) {
    const port = 8900 + (first - 8900 + k) % 100;
    const ok = await new Promise(res => { server.once('error', () => res(false)); server.listen(port, '127.0.0.1', () => { server.removeAllListeners('error'); res(true); }); });
    if (ok) return { url: `http://127.0.0.1:${port}/`, close: () => { server.closeAllConnections(); server.close(); } };
  }
  throw new Error('no free port in 8900-8999');
}
