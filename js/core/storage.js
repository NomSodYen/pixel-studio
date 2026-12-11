// IndexedDB project store. Browser only, but importing in Node is safe
// (nothing touches indexedDB until openStore() is called).
import { serializeDoc, parseDoc } from './pxs.js';

const DB_NAME = 'pixel-studio';
const DB_VERSION = 1;
const STORE = 'projects';

export class StorageError extends Error {
  constructor(message, kind = 'other', cause) {
    super(message);
    this.name = 'StorageError';
    this.kind = kind;
    if (cause) this.cause = cause;
  }
}

export function toStorageError(err) {
  if (err instanceof StorageError) return err;
  const name = err && err.name;
  let kind = 'other';
  if (name === 'QuotaExceededError') kind = 'quota';
  else if (name === 'SecurityError' || name === 'InvalidStateError') kind = 'unavailable';
  return new StorageError((err && err.message) || String(err), kind, err);
}

// Resolve with request.result once the request succeeds.
function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(toStorageError(r.error));
  });
}

// Run fn(objectStore) in one transaction; resolve (with fn's value) only on oncomplete.
function tx(db, mode, fn) {
  return new Promise((resolve, reject) => {
    let t, value;
    try {
      t = db.transaction(STORE, mode);
      value = fn(t.objectStore(STORE));
      if (value && typeof value.catch === 'function') value.catch(() => {}); // tx handlers report the failure
    } catch (e) {
      reject(toStorageError(e));
      return;
    }
    t.oncomplete = () => resolve(value);
    t.onerror = () => reject(toStorageError(t.error));
    t.onabort = () => reject(toStorageError(t.error));
  });
}

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined' || !indexedDB) {
      reject(new StorageError('IndexedDB is not available', 'unavailable'));
      return;
    }
    let r;
    try {
      r = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (e) {
      reject(toStorageError(e));
      return;
    }
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(toStorageError(r.error));
    r.onblocked = () => reject(new StorageError('IndexedDB open blocked', 'unavailable'));
  });
}

// A connection can die while the app sits in the background (iOS): InvalidStateError /
// UnknownError, or db.onclose. Reopen and retry the call once.
const isStale = (e) => !!e && !!e.cause && (e.cause.name === 'InvalidStateError' || e.cause.name === 'UnknownError');

export async function openStore() {
  let db = null;
  const connect = async () => {
    const d = await openDb();
    d.onclose = () => { if (db === d) db = null; };
    d.onversionchange = () => { d.close(); if (db === d) db = null; };
    db = d;
    return d;
  };
  await connect();
  const run = async (mode, fn) => {
    try {
      return await tx(db || (await connect()), mode, fn);
    } catch (e) {
      if (!isStale(e)) throw e;
      db = null;
      return tx(await connect(), mode, fn);
    }
  };
  return {
    async saveProject(doc, thumbDataUrl) {
      let record;
      try {
        record = { id: doc.id, name: doc.name, updatedAt: Date.now(), thumb: thumbDataUrl, pxs: serializeDoc(doc) };
      } catch (e) {
        throw toStorageError(e);
      }
      await run('readwrite', (s) => { s.put(record); });
    },
    async loadProject(id) {
      const rec = await run('readonly', (s) => req(s.get(id)));
      if (!rec) throw new StorageError('Project not found', 'other');
      try {
        return parseDoc(rec.pxs);
      } catch (e) {
        throw toStorageError(e);
      }
    },
    async listProjects() {
      const all = await run('readonly', (s) => req(s.getAll()));
      return all
        .map(({ id, name, updatedAt, thumb }) => ({ id, name, updatedAt, thumb }))
        .sort((a, b) => b.updatedAt - a.updatedAt);
    },
    async deleteProject(id) {
      await run('readwrite', (s) => { s.delete(id); });
    },
    async renameProject(id, name) {
      await run('readwrite', (s) => new Promise((resolve, reject) => {
        const g = s.get(id);
        g.onsuccess = () => {
          const rec = g.result;
          if (!rec) { reject(new StorageError('Project not found', 'other')); return; }
          rec.name = name;
          try {
            const doc = parseDoc(rec.pxs);
            doc.name = name;
            rec.pxs = serializeDoc(doc);
          } catch { /* keep record name only */ }
          const p = s.put(rec);
          p.onsuccess = () => resolve();
          p.onerror = () => reject(toStorageError(p.error));
        };
        g.onerror = () => reject(toStorageError(g.error));
      }));
    },
    async requestPersist() {
      try {
        if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.persist) {
          return !!(await navigator.storage.persist());
        }
      } catch { /* unsupported */ }
      return false;
    },
  };
}
