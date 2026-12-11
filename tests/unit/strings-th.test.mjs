import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDoc, parseBackup } from '../../js/core/pxs.js';
import { TH } from '../../js/ui/strings-th.js';

const JS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'js');

test('pxs.js has no Thai literals of its own: errors come from strings-th.js', () => {
  const src = fs.readFileSync(path.join(JS, 'core', 'pxs.js'), 'utf8');
  assert.ok(!/[\u0E00-\u0E7F]/.test(src), 'Thai text found in pxs.js');
  assert.throws(() => parseDoc('nope'), (e) => e.message === TH.pxs.notPxs);
  assert.throws(() => parseBackup('{"format":"pxs-backup","version":1}'), (e) => e.message === TH.pxs.badBackup);
});
