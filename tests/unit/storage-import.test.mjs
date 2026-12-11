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

test('toStorageError maps error names to kinds', async () => {
  const { toStorageError, StorageError } = await import('../../js/core/storage.js');
  assert.equal(toStorageError({ name: 'QuotaExceededError' }).kind, 'quota');
  assert.equal(toStorageError({ name: 'SecurityError' }).kind, 'unavailable');
  assert.equal(toStorageError({ name: 'InvalidStateError' }).kind, 'unavailable');
  assert.equal(toStorageError({ name: 'DataError', message: 'm' }).kind, 'other');
  assert.equal(toStorageError(null).kind, 'other');
  const se = new StorageError('x', 'quota');
  assert.equal(toStorageError(se), se);
});

test('PxsError and serialize failures are wrapped as StorageError other with cause', async () => {
  const { toStorageError } = await import('../../js/core/storage.js');
  const { PxsError } = await import('../../js/core/pxs.js');
  const p = new PxsError('ข้อมูลภาพในไฟล์เสียหาย');
  const w = toStorageError(p);
  assert.equal(w.kind, 'other');
  assert.equal(w.message, p.message);
  assert.equal(w.cause, p);
});
