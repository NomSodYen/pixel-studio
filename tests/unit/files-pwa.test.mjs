import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { safeFileName, exportFileName, backupFileName, backupDue, scaleNearest, planRestore, viewScale } from '../../js/core/files.js';
import { shouldRegisterSW } from '../../js/core/pwa.js';
import { PixelImage, rgba } from '../../js/core/image.js';
import { BUILD } from '../../js/version.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const swSource = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');

test('safeFileName strips / \\ : * ? " < > | and falls back to "pixel"', () => {
  assert.equal(safeFileName('a/b\\c:d*e?f"g<h>i|j'), 'abcdefghij');
  assert.equal(safeFileName('ลังไม้ 32'), 'ลังไม้ 32');
  assert.equal(safeFileName('/\\:*?"<>|'), 'pixel');
  assert.equal(safeFileName('   '), 'pixel');
  assert.equal(safeFileName(undefined), 'pixel');
});

test('export / backup file names', () => {
  assert.equal(exportFileName('ลังไม้', 32, 16), 'ลังไม้_32x16.png');
  assert.equal(exportFileName('a/b', 32, 16, 8), 'ab_32x16_8x.png');
  assert.equal(backupFileName(new Date(2026, 11, 5)), 'pixel-studio-backup-20261205.pxsb');
});

test('viewScale: longest side about 2048 px, never below 8x', () => {
  assert.equal(viewScale(32, 32), 64);
  assert.equal(viewScale(16, 16), 128);
  assert.equal(viewScale(64, 32), 32);
  assert.equal(viewScale(128, 128), 16);
  assert.equal(viewScale(200, 120), 10);
  assert.equal(viewScale(256, 256), 8);
  assert.equal(viewScale(4, 3), 512);
  assert.equal(viewScale(300, 10), 8);
});

test('backupDue: only with projects; missing or older than 3 days', () => {
  const now = 10 * 86400000;
  assert.equal(backupDue({ hasProjects: false, lastBackupAt: undefined, now }), false);
  assert.equal(backupDue({ hasProjects: true, lastBackupAt: undefined, now }), true);
  assert.equal(backupDue({ hasProjects: true, lastBackupAt: now - 2 * 86400000, now }), false);
  assert.equal(backupDue({ hasProjects: true, lastBackupAt: now - 3 * 86400000 - 1, now }), true);
});

test('scaleNearest makes exact k x k blocks', () => {
  const img = new PixelImage(2, 2);
  const A = rgba(255, 0, 0, 255), B = rgba(0, 0, 255, 128);
  img.set(0, 0, A); img.set(1, 1, B);
  const o = scaleNearest(img, 8);
  assert.equal(o.w, 16); assert.equal(o.h, 16);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    const want = x < 8 && y < 8 ? A : x >= 8 && y >= 8 ? B : 0;
    assert.equal(o.get(x, y), want, `${x},${y}`);
  }
  assert.equal(scaleNearest(img, 1).get(0, 0), A);
  assert.throws(() => scaleNearest(img, 1.5));
});

test('planRestore copies projects whose id already exists', () => {
  let n = 0;
  const docs = [{ id: 'a', name: 'ลัง' }, { id: 'b', name: 'x'.repeat(32) }, { id: 'b', name: 'dup' }];
  const out = planRestore(docs, ['a'], { newId: () => 'new' + ++n, suffix: ' (กู้คืน)' });
  assert.deepEqual(out.map((o) => o.copy), [true, false, true]);
  assert.equal(out[0].doc.id, 'new1');
  assert.equal(out[0].doc.name, 'ลัง (กู้คืน)');
  assert.equal(out[1].doc.id, 'b');
  assert.equal(out[2].doc.id, 'new2');
  assert.ok(out[2].doc.name.length <= 32);
  assert.equal(docs[0].id, 'a'); // input not mutated
});

test('shouldRegisterSW: https/localhost only; ?test=1 blocks unless ?sw=1', () => {
  const t = (protocol, hostname, search = '') => shouldRegisterSW({ protocol, hostname, search });
  assert.equal(t('https:', 'x.github.io'), true);
  assert.equal(t('http:', 'localhost'), true);
  assert.equal(t('http:', '127.0.0.1'), true);
  assert.equal(t('http:', '192.168.1.5'), false);
  assert.equal(t('file:', ''), false);
  assert.equal(t('http:', '127.0.0.1', '?test=1'), false);
  assert.equal(t('http:', '127.0.0.1', '?test=1&sw=1'), true);
  assert.equal(t('https:', 'x.github.io', '?test=1'), false);
});

function swPrecache() {
  const m = /const PRECACHE = (\[[\s\S]*?\n\]);/.exec(swSource);
  assert.ok(m, 'PRECACHE list found in sw.js');
  return vm.runInNewContext(m[1]);
}

test('sw.js: every PRECACHE entry exists on disk', () => {
  for (const u of swPrecache()) {
    const f = u === './' ? 'index.html' : u;
    assert.ok(fs.existsSync(path.join(ROOT, f)), `missing ${u}`);
  }
});

test('sw.js: every app file is in PRECACHE', () => {
  const listed = new Set(swPrecache());
  const walk = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]);
  const files = [...walk('js'), ...walk('css'), ...walk('data'), ...walk('icons'),
    ...fs.readdirSync(path.join(ROOT, 'fonts')).filter((f) => f.endsWith('.otf')).map((f) => `fonts/${f}`),
    'index.html', 'manifest.webmanifest'];
  for (const f of files) assert.ok(listed.has(f), `${f} is not precached`);
});

test('sw.js BUILD matches js/version.js and CACHE derives from it', () => {
  const m = /const BUILD = '([^']+)'/.exec(swSource);
  assert.ok(m);
  assert.equal(m[1], BUILD);
  assert.match(swSource, /const CACHE = 'pixel-studio-' \+ BUILD;/);
});

test('manifest has the required fields and its icons exist', () => {
  const mf = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.webmanifest'), 'utf8'));
  assert.equal(mf.name, 'Pixel Studio');
  assert.equal(mf.display, 'standalone');
  assert.equal(mf.background_color, '#20241b');
  assert.equal(mf.theme_color, '#20241b');
  assert.equal(mf.start_url, './');
  assert.equal(mf.scope, './');
  assert.ok(mf.icons.some((i) => i.purpose === 'maskable'));
  for (const i of mf.icons) assert.ok(fs.existsSync(path.join(ROOT, i.src)), i.src);
});

test('planRestore gives a new id to any id containing a bar, and clears the game id of copies', () => {
  let n = 0;
  const ch = (id, gameId) => ({ id, name: 'c', kind: 'character', gameId });
  const out = planRestore([ch('X|Y', 'hero'), ch('a', 'k'), ch('b', 'keep')], ['a'], { newId: () => 'new' + ++n, suffix: ' (กู้คืน)' });
  assert.equal(out[0].copy, true);
  assert.equal(out[0].doc.id, 'new1');
  assert.equal(out[0].doc.gameId, '');
  assert.equal(out[1].doc.id, 'new2');
  assert.equal(out[1].doc.gameId, '');
  assert.equal(out[2].copy, false);
  assert.equal(out[2].doc.gameId, 'keep');
});
