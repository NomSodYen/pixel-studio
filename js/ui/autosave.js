// Autosave: debounce 400 ms after any change, one save in flight per app (latest change queued),
// flush on demand. The core (createAutosave) has no DOM so it is unit-tested in Node;
// attachAutosaveEvents / makeThumbDataUrl are the browser parts.
import { flatten } from '../core/doc.js';
import { isCharacter, frameImage, HOME_FRAME } from '../core/anim.js';

export function createAutosave({ store, getDoc, makeThumb, beforeFlush, onError, onSaved, delay = 400 }) {
  let timer = 0;
  let rev = 0; // bumped on every change
  let savedRev = 0; // rev captured by the last successful save
  let inflight = null;
  let lastFailed = false;
  let persisted = false;

  const isDirty = () => rev !== savedRev;

  function schedule() {
    if (!getDoc()) return;
    rev++;
    clearTimeout(timer);
    timer = setTimeout(() => { timer = 0; kick(); }, delay);
  }

  async function doSave() {
    const doc = getDoc();
    const startRev = rev;
    if (!doc) { savedRev = startRev; return; }
    let thumb;
    try { thumb = makeThumb ? makeThumb(doc) : undefined; } catch { thumb = undefined; }
    try {
      await store.saveProject(doc, thumb);
      savedRev = startRev;
      lastFailed = false;
      if (!persisted) {
        persisted = true;
        try { Promise.resolve(store.requestPersist()).catch(() => {}); } catch { /* unsupported */ }
      }
      if (onSaved) onSaved(doc);
    } catch (e) {
      lastFailed = true;
      if (onError) onError(e);
    }
  }

  function kick() {
    if (inflight || !isDirty()) return;
    inflight = doSave().then(() => {
      inflight = null;
      // a change arrived while saving: save the latest (but never loop on a failing store)
      if (isDirty() && !lastFailed) kick();
    });
  }

  // Save everything now. Resolves true when nothing is left unsaved.
  async function flush({ commit = false } = {}) {
    if (commit && beforeFlush) beforeFlush();
    clearTimeout(timer);
    timer = 0;
    lastFailed = false;
    for (;;) {
      if (inflight) await inflight;
      if (!isDirty() || lastFailed) break;
      kick();
    }
    return !isDirty();
  }

  // Forget pending work (the doc is being replaced). Call after flush().
  function reset() {
    clearTimeout(timer);
    timer = 0;
    savedRev = rev;
    lastFailed = false;
  }

  return { schedule, flush, reset, isDirty, get saving() { return !!inflight; } };
}

const THUMB_MAX = 64;

// <= 64 px on the longest side, nearest neighbour (small docs keep their native size).
export function makeThumbDataUrl(doc) {
  const flat = isCharacter(doc) ? frameImage(doc, HOME_FRAME) : flatten(doc, { useOpacity: false });
  const src = document.createElement('canvas');
  src.width = doc.w;
  src.height = doc.h;
  src.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(flat.data.buffer.slice(0)), doc.w, doc.h), 0, 0);
  const s = Math.min(1, THUMB_MAX / Math.max(doc.w, doc.h));
  if (s === 1) return src.toDataURL('image/png');
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(doc.w * s));
  out.height = Math.max(1, Math.round(doc.h * s));
  const g = out.getContext('2d');
  g.imageSmoothingEnabled = false;
  g.drawImage(src, 0, 0, out.width, out.height);
  return out.toDataURL('image/png');
}

// Anything that changes the saved project: history push/undo/redo (strokes, layer ops), layer
// switch, rename (names are not undoable, so they get their own event).
export function attachAutosaveEvents(autosave, { isActive }) {
  document.addEventListener('ps-action', (e) => {
    if (!isActive()) return;
    if (e.detail === 'history' || e.detail === 'rename' || e.detail === 'layer' || e.detail === 'frame' || e.detail === 'meta') autosave.schedule();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && isActive()) autosave.flush({ commit: true });
  });
  window.addEventListener('pagehide', () => { if (isActive()) autosave.flush({ commit: true }); });
}
