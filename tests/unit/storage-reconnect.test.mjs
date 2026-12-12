import { test } from 'node:test';
import assert from 'node:assert/strict';

// A tiny fake IndexedDB: one object store, callbacks fired asynchronously like the real thing.
function makeFake({ failFirstTx = 'InvalidStateError' } = {}) {
  const records = new Map();
  const log = { opens: 0, txs: 0, aborts: 0, throwOnDelete: false };
  const dbs = [];
  const later = (f) => setTimeout(f, 0);
  const request = (value) => {
    const r = { result: undefined, error: null, onsuccess: null, onerror: null };
    later(() => { r.result = value(); if (r.onsuccess) r.onsuccess(); });
    return r;
  };
  const makeDb = (throwOnce) => {
    let thrown = false;
    const db = {
      objectStoreNames: { contains: () => true },
      onclose: null,
      close() {},
      transaction() {
        log.txs++;
        if (throwOnce && !thrown) { thrown = true; throw new DOMException('connection is closing', throwOnce); }
        const t = { oncomplete: null, onerror: null, onabort: null, error: null };
        t.objectStore = () => ({
          put: (rec) => request(() => { records.set(rec.id, rec); }),
          get: (id) => request(() => records.get(id)),
          getAll: () => request(() => [...records.values()]),
          delete: (id) => { if (log.throwOnDelete) throw new DOMException('bad key', 'DataError'); return request(() => { records.delete(id); }); },
        });
        t.abort = () => { log.aborts++; };
        later(() => later(() => { if (t.oncomplete) t.oncomplete(); }));
        return t;
      },
    };
    return db;
  };
  let first = true;
  const indexedDB = {
    open() {
      log.opens++;
      const r = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
      const db = makeDb(first ? failFirstTx : null);
      first = false;
      dbs.push(db);
      later(() => { r.result = db; if (r.onsuccess) r.onsuccess(); });
      return r;
    },
  };
  return { indexedDB, log, records, dbs };
}

async function withFake(opts, fn) {
  const prev = globalThis.indexedDB;
  const fake = makeFake(opts);
  const prevRange = globalThis.IDBKeyRange;
  globalThis.indexedDB = fake.indexedDB;
  globalThis.IDBKeyRange = { bound: (lo, hi) => ({ lo, hi }) }; // deleteProject always clears the cel range
  try { await fn(fake); } finally { globalThis.indexedDB = prev; globalThis.IDBKeyRange = prevRange; }
}

test('a connection that throws InvalidStateError once is reopened and the call retried', async () => {
  await withFake({ failFirstTx: 'InvalidStateError' }, async (fake) => {
    const { openStore } = await import('../../js/core/storage.js');
    const store = await openStore();
    assert.equal(fake.log.opens, 1);
    const list = await store.listProjects();
    assert.deepEqual(list, []);
    assert.equal(fake.log.opens, 2, 'reopened once');
    await store.deleteProject('x'); // keeps working on the new connection
    assert.equal(fake.log.opens, 2);
  });
});

test('UnknownError is retried too, but only once', async () => {
  await withFake({ failFirstTx: 'UnknownError' }, async (fake) => {
    const { openStore } = await import('../../js/core/storage.js');
    const store = await openStore();
    await store.deleteProject('x');
    assert.equal(fake.log.opens, 2);
  });
  // a db that always fails: the second failure is reported, not retried forever
  const prev = globalThis.indexedDB;
  let opens = 0;
  globalThis.indexedDB = {
    open() {
      opens++;
      const r = { onsuccess: null };
      setTimeout(() => {
        r.result = { objectStoreNames: { contains: () => true }, close() {}, transaction() { throw new DOMException('x', 'InvalidStateError'); } };
        r.onsuccess();
      }, 0);
      return r;
    },
  };
  try {
    const { openStore } = await import('../../js/core/storage.js');
    const store = await openStore();
    await assert.rejects(store.listProjects(), (e) => e.kind === 'unavailable');
    assert.equal(opens, 2);
  } finally { globalThis.indexedDB = prev; }
});

test('after db.onclose the next call opens a fresh connection first', async () => {
  await withFake({ failFirstTx: null }, async (fake) => {
    const { openStore } = await import('../../js/core/storage.js');
    const store = await openStore();
    assert.equal(fake.log.opens, 1);
    assert.equal(typeof fake.dbs[0].onclose, 'function', 'store listens for close');
    fake.dbs[0].onclose(); // iOS killed the connection while the app was suspended
    fake.dbs[0].transaction = () => { throw new DOMException('closed', 'InvalidStateError'); };
    await store.listProjects();
    assert.equal(fake.log.opens, 2);
    assert.equal(fake.log.txs >= 1, true);
  });
});

test('tx aborts the transaction when fn throws synchronously after issuing a request', async () => {
  await withFake({ failFirstTx: null }, async (fake) => {
    const { openStore } = await import('../../js/core/storage.js');
    const { createCharacter } = await import('../../js/core/anim.js');
    const store = await openStore();
    const doc = createCharacter({ name: 'x' });
    fake.log.throwOnDelete = true; // the fresh save puts the record, then deletes the cel range: that throws
    await assert.rejects(store.saveProject(doc, ''), (e) => e.kind !== undefined);
    assert.equal(fake.log.aborts >= 1, true, 'the half-issued transaction was aborted');
  });
});
