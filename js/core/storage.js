// IndexedDB project store. Browser only, but importing in Node is safe
// (nothing touches indexedDB until openStore() is called).
import { serializeDoc, parseDoc, characterMeta, characterFromMeta, isValidCel } from './pxs.js';
import { planCelWrites } from './celstore.js';
import { isCharacter } from './anim.js';

const DB_NAME = 'pixel-studio';
const DB_VERSION = 2;
const STORE = 'projects';
const CELS = 'cels';
const BLOCKED_WAIT_MS = 5000; // how long an older tab gets to close its connection

// All cel records of one project: keys 'projectId|layerId|frame'.
const celRange = (id) => IDBKeyRange.bound(id + '|', id + '|\uffff');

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

// Run fn(projectsStore, transaction) in one transaction; resolve (with fn's value) only on oncomplete.
// `stores` lists every store the transaction needs (use t.objectStore(CELS) for the cel store).
function tx(db, mode, fn, stores = STORE) {
  return new Promise((resolve, reject) => {
    let t, value;
    try {
      t = db.transaction(stores, mode);
      value = fn(t.objectStore(STORE), t);
      if (value && typeof value.catch === 'function') value.catch(() => {}); // tx handlers report the failure
    } catch (e) {
      if (t) { try { t.abort(); } catch { /* already finished */ } } // never let half-issued requests auto-commit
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
    let settled = false;
    let timer = 0;
    try {
      r = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (e) {
      reject(toStorageError(e));
      return;
    }
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(CELS)) db.createObjectStore(CELS, { keyPath: 'k' });
    };
    r.onsuccess = () => {
      clearTimeout(timer);
      if (settled) { r.result.close(); return; } // we already gave up waiting
      settled = true;
      resolve(r.result);
    };
    r.onerror = () => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(toStorageError(r.error));
    };
    // An older tab still holds the previous version open: release-1 tabs close on versionchange,
    // so give it a moment before failing.
    r.onblocked = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new StorageError('IndexedDB open blocked', 'unavailable'));
      }, BLOCKED_WAIT_MS);
    };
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
  const run = async (mode, fn, stores) => {
    try {
      return await tx(db || (await connect()), mode, fn, stores);
    } catch (e) {
      if (!isStale(e)) throw e;
      db = null;
      return tx(await connect(), mode, fn, stores);
    }
  };
  const saved = new Map(); // projectId -> Map<fullCelKey, Uint32Array> as of the last completed save/load
  const api = {
    lastWrite: null,
    async saveProject(doc, thumbDataUrl) {
      if (!isCharacter(doc)) {
        let record;
        try {
          record = { id: doc.id, name: doc.name, updatedAt: Date.now(), thumb: thumbDataUrl, pxs: serializeDoc(doc) };
        } catch (e) {
          throw toStorageError(e);
        }
        await run('readwrite', (s) => { s.put(record); });
        return;
      }
      let record, plan;
      try {
        record = { id: doc.id, name: doc.name, updatedAt: Date.now(), thumb: thumbDataUrl, kind: 'character', meta: characterMeta(doc) };
        plan = planCelWrites(saved.get(doc.id), doc);
      } catch (e) {
        throw toStorageError(e);
      }
      await run('readwrite', (s, t) => {
        const cs = t.objectStore(CELS);
        s.put(record);
        if (plan.fresh) cs.delete(celRange(doc.id));
        for (const p of plan.puts) cs.put({ k: p.k, data: p.data });
        for (const k of plan.deletes) cs.delete(k);
      }, [STORE, CELS]);
      saved.set(doc.id, plan.next); // only after the transaction completed
      api.lastWrite = { puts: plan.puts.length, deletes: plan.deletes.length };
    },
    async loadProject(id) {
      const { rec, cels } = await run('readonly', (s, t) => new Promise((resolve, reject) => {
        const g = s.get(id);
        g.onerror = () => reject(toStorageError(g.error));
        g.onsuccess = () => {
          const rec = g.result;
          if (!rec || rec.kind !== 'character') { resolve({ rec, cels: [] }); return; }
          const c = t.objectStore(CELS).getAll(celRange(id));
          c.onsuccess = () => resolve({ rec, cels: c.result });
          c.onerror = () => reject(toStorageError(c.error));
        };
      }), [STORE, CELS]);
      if (!rec) throw new StorageError('Project not found', 'other');
      try {
        if (rec.kind !== 'character') return parseDoc(rec.pxs);
        const cut = id.length + 1;
        // A stray record (layer not in the doc, or a frame key the template does not have) is skipped, never fatal.
        const layerIds = new Set(((rec.meta && rec.meta.layers) || []).map((L) => L && L.id));
        const template = rec.meta && rec.meta.sheet && rec.meta.sheet.template;
        const valid = cels.filter((c) => isValidCel(template, layerIds, c.k.slice(cut), c.data));
        const doc = characterFromMeta(rec.meta, valid.map((c) => [c.k.slice(cut), c.data]));
        saved.set(id, new Map(cels.map((c) => [c.k, c.data])));
        return doc;
      } catch (e) {
        throw toStorageError(e);
      }
    },
    async listProjects() {
      const all = await run('readonly', (s) => req(s.getAll()));
      return all
        .map(({ id, name, updatedAt, thumb, kind, meta }) => ({
          id, name, updatedAt, thumb, kind: kind || 'image',
          ...(kind === 'character' ? { gameId: (meta && typeof meta.gameId === 'string' && meta.gameId) || '' } : {}),
        }))
        .sort((a, b) => b.updatedAt - a.updatedAt);
    },
    async deleteProject(id) {
      await run('readwrite', (s, t) => new Promise((resolve, reject) => {
        const g = s.get(id);
        g.onerror = () => reject(toStorageError(g.error));
        g.onsuccess = () => {
          s.delete(id);
          t.objectStore(CELS).delete(celRange(id)); // always: the record may be gone or not a character
          resolve();
        };
      }), [STORE, CELS]);
      saved.delete(id);
    },
    async renameProject(id, name) {
      await run('readwrite', (s) => new Promise((resolve, reject) => {
        const g = s.get(id);
        g.onsuccess = () => {
          const rec = g.result;
          if (!rec) { reject(new StorageError('Project not found', 'other')); return; }
          rec.name = name;
          if (rec.kind === 'character') {
            if (rec.meta) rec.meta.name = name;
          } else {
            try {
              const doc = parseDoc(rec.pxs);
              doc.name = name;
              rec.pxs = serializeDoc(doc);
            } catch { /* keep record name only */ }
          }
          const p = s.put(rec);
          p.onsuccess = () => resolve();
          p.onerror = () => reject(toStorageError(p.error));
        };
        g.onerror = () => reject(toStorageError(g.error));
      }));
    },
    // Record-only: set a character's game id without rewriting its layers or cels (Home batch export).
    async setGameId(id, gameId) {
      await run('readwrite', (s) => new Promise((resolve, reject) => {
        const g = s.get(id);
        g.onsuccess = () => {
          const rec = g.result;
          if (!rec) { reject(new StorageError('Project not found', 'other')); return; }
          if (rec.kind === 'character' && rec.meta) {
            rec.meta.gameId = gameId;
            const p = s.put(rec);
            p.onsuccess = () => resolve();
            p.onerror = () => reject(toStorageError(p.error));
          } else resolve();
        };
        g.onerror = () => reject(toStorageError(g.error));
      }));
    },
    // Number of cel records stored for one project (test hook).
    async countCels(projectId) {
      return run('readonly', (s, t) => req(t.objectStore(CELS).count(celRange(projectId))), [STORE, CELS]);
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
  return api;
}
