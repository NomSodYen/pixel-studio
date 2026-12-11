import { test } from 'node:test';
import assert from 'node:assert/strict';

test('storage.js imports cleanly in Node and exports openStore + StorageError', async () => {
  const m = await import('../../js/core/storage.js');
  assert.equal(typeof m.openStore, 'function');
  const e = new m.StorageError('x', 'quota');
  assert.ok(e instanceof Error);
  assert.equal(e.kind, 'quota');
});

test('openStore rejects with kind unavailable when IndexedDB is missing', async () => {
  const { openStore } = await import('../../js/core/storage.js');
  await assert.rejects(openStore(), (e) => e.kind === 'unavailable');
});
