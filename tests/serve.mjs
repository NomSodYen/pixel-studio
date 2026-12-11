// Static dev server for app/. Usage: node tests/serve.mjs [port=8790]
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.otf': 'font/otf',
  '.svg': 'image/svg+xml',
};

export function startServer(port = 8790) {
  const overrides = new Map(); // pathname -> (Buffer) => Buffer, lets tests serve a patched file
  const server = http.createServer(async (req, res) => {
    try {
      let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (rel.endsWith('/')) rel += 'index.html';
      const file = path.resolve(ROOT, '.' + rel);
      if (file !== ROOT && !file.startsWith(ROOT + path.sep)) {
        res.writeHead(403).end('forbidden');
        return;
      }
      let data = await fs.readFile(file);
      const ov = overrides.get(rel);
      if (ov) data = ov(data);
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(data);
    } catch {
      res.writeHead(404, { 'Cache-Control': 'no-store' }).end('not found');
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        override: (pathname, fn) => (fn ? overrides.set(pathname, fn) : overrides.delete(pathname)),
        close: () => new Promise((r) => { server.close(r); server.closeAllConnections?.(); }),
      });
    });
  });
}

if (process.argv[1]?.endsWith('serve.mjs')) {
  const { port } = await startServer(Number(process.argv[2]) || 8790);
  console.log(`serving ${ROOT} at http://127.0.0.1:${port}/`);
}
