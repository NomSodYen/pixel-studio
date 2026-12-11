// sha256 over sw.js + every PRECACHE file (in list order). Text files are hashed with LF endings so
// a Windows checkout (CRLF) gives the same hash as Linux.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEXT = new Set(['.js', '.css', '.html', '.json', '.webmanifest', '.mjs', '.txt']);

export function readBuild() {
  return /BUILD = '([^']+)'/.exec(fs.readFileSync(path.join(ROOT, 'js/version.js'), 'utf8'))[1];
}

export function computePrecacheHash(root = ROOT) {
  const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  const list = vm.runInNewContext(/const PRECACHE = (\[[\s\S]*?\n\]);/.exec(sw)[1]);
  const h = crypto.createHash('sha256');
  for (const name of ['sw.js', ...list.filter((u) => u !== './')]) {
    let buf = fs.readFileSync(path.join(root, name));
    if (TEXT.has(path.extname(name).toLowerCase())) buf = Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'));
    h.update(name + '\0').update(buf).update('\0');
  }
  return h.digest('hex');
}

export const HASH_FILE = path.join(ROOT, 'precache.hash');
export function readRecorded() {
  try {
    const [build, hash] = fs.readFileSync(HASH_FILE, 'utf8').trim().split(/\s+/);
    return { build, hash };
  } catch { return { build: '', hash: '' }; }
}
