// Static dev server, no dependencies: node tools/serve.mjs [port]
import http from 'node:http'; import fs from 'node:fs/promises'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), port = +(process.argv[2] || 8160);
const T = { '.html':'text/html', '.js':'text/javascript', '.mjs':'text/javascript', '.wgsl':'text/plain', '.css':'text/css', '.json':'application/json', '.png':'image/png', '.svg':'image/svg+xml' };
http.createServer(async (q, r) => {
  let p = decodeURIComponent(new URL(q.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(root, p); if (!f.startsWith(root + path.sep)) { r.writeHead(403).end(); return; }
  try { const b = await fs.readFile(f); r.writeHead(200, { 'content-type': T[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(b); }
  catch { r.writeHead(404).end('not found'); }
}).listen(port, '127.0.0.1', () => console.log('http://localhost:' + port));
