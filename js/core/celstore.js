// Incremental save planning for character docs: one IndexedDB record per non-empty cel, and only the
// cels that changed since the last save are written. No DOM, no IndexedDB (unit-tested in Node).
import { isEmptyData } from './anim.js';

export function celKey(projectId, layerId, frame) {
  return `${projectId}|${layerId}|${frame}`;
}

function sameData(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// saved: Map<fullKey, Uint32Array> from the last completed save, or undefined when this project was
// never saved/loaded in this session (then every cel is written and the old range is wiped).
// Returns {fresh, puts, deletes, next}; `next` becomes the new `saved` once the transaction completes.
export function planCelWrites(saved, doc) {
  const fresh = saved === undefined;
  const puts = [];
  const next = new Map();
  for (const layer of doc.layers) {
    for (const [frame, img] of layer.cels) {
      if (isEmptyData(img.data)) continue;
      const k = celKey(doc.id, layer.id, frame);
      const old = fresh ? undefined : saved.get(k);
      if (old && sameData(old, img.data)) {
        next.set(k, old); // unchanged: reuse the copy
      } else {
        const copy = img.data.slice();
        next.set(k, copy);
        puts.push({ k, data: copy });
      }
    }
  }
  const deletes = [];
  if (!fresh) for (const k of saved.keys()) if (!next.has(k)) deletes.push(k);
  return { fresh, puts, deletes, next };
}
