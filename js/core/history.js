// Undo/redo: pixel stroke recording and a patch history. No DOM, no deps.
import { clampActive } from './doc.js';
import { setFrame, ownCel, setCelData } from './anim.js';

export class StrokeBuffer {
  constructor(layer) {
    this.layer = layer;
    this.img = layer.img; // taken once: later frame changes must not redirect the stroke
    this.frame = layer.frameKey ?? null;
    this.before = new Map(); // pixel index -> first 'before' value
  }
  set(x, y, c) {
    const img = this.img;
    if (!img.inBounds(x, y)) return;
    const i = y * img.w + x;
    if (!this.before.has(i)) this.before.set(i, img.data[i]);
    img.data[i] = c;
  }
  revert() {
    const d = this.img.data;
    for (const [i, v] of this.before) d[i] = v;
    this.before.clear();
  }
  get changed() {
    const d = this.img.data;
    let n = 0;
    for (const [i, v] of this.before) if (d[i] !== v) n++;
    return n;
  }
  toPatch() {
    const d = this.img.data;
    const idx = [];
    for (const [i, v] of this.before) if (d[i] !== v) idx.push(i);
    if (!idx.length) return null;
    idx.sort((a, b) => a - b);
    const before = new Uint32Array(idx.length);
    const after = new Uint32Array(idx.length);
    idx.forEach((i, k) => { before[k] = this.before.get(i); after[k] = d[i]; });
    return { type: 'pixels', layerId: this.layer.id, frame: this.frame, idx: Uint32Array.from(idx), before, after };
  }
}

// Returns true if the doc changed.
function apply(patch, doc, forward) {
  switch (patch.type) {
    case 'pixels': {
      const layer = doc.layers.find((l) => l.id === patch.layerId);
      if (!layer) return false; // layer gone: nothing to change
      const vals = forward ? patch.after : patch.before;
      if (patch.frame) setFrame(doc, patch.frame);
      const d = (patch.frame ? ownCel(layer, patch.frame) : layer.img).data;
      for (let k = 0; k < patch.idx.length; k++) d[patch.idx[k]] = vals[k];
      return true;
    }
    case 'cels': {
      for (const c of patch.changes) {
        const layer = doc.layers.find((l) => l.id === c.layerId);
        if (layer) setCelData(layer, c.frame, forward ? c.after : c.before);
      }
      const sheet = forward ? patch.sheetAfter : patch.sheetBefore;
      if (sheet) {
        doc.sheet.dirMode = sheet.dirMode;
        doc.sheet.unlinked = [...sheet.unlinked];
      }
      setFrame(doc, forward ? patch.frameAfter : patch.frameBefore);
      return true;
    }
    case 'layer-add':
    case 'layer-remove': {
      const adding = (patch.type === 'layer-add') === forward;
      if (adding) doc.layers.splice(patch.index, 0, patch.layer);
      else doc.layers.splice(patch.index, 1);
      doc.active = forward ? patch.activeAfter : patch.activeBefore;
      clampActive(doc);
      return true;
    }
    case 'layer-move': {
      const [from, to] = forward ? [patch.from, patch.to] : [patch.to, patch.from];
      const [layer] = doc.layers.splice(from, 1);
      doc.layers.splice(to, 0, layer);
      doc.active = forward ? patch.activeAfter : patch.activeBefore;
      clampActive(doc);
      return true;
    }
    case 'layer-prop': {
      const layer = doc.layers.find((l) => l.id === patch.layerId);
      if (!layer) return false;
      layer[patch.key] = forward ? patch.after : patch.before;
      return true;
    }
    default:
      return false;
  }
}

export class History {
  constructor(limit = 500) {
    this.limit = limit;
    this.undoStack = [];
    this.redoStack = [];
    this.onChange = null;
    this.beforeUndoRedo = null; // optional hook, runs first; returning true means it used up this undo/redo
  }
  push(patch) {
    if (!patch) return;
    this.undoStack.push(patch);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack.length = 0;
    this._changed();
  }
  // A patch whose target layer no longer exists is consumed but changes nothing -> false.
  undo(doc) {
    if (this.beforeUndoRedo && this.beforeUndoRedo()) return true;
    const p = this.undoStack.pop();
    if (!p) return false;
    this.redoStack.push(p);
    const ok = apply(p, doc, false);
    this._changed();
    return ok;
  }
  redo(doc) {
    if (this.beforeUndoRedo && this.beforeUndoRedo()) return true;
    const p = this.redoStack.pop();
    if (!p) return false;
    this.undoStack.push(p);
    const ok = apply(p, doc, true);
    this._changed();
    return ok;
  }
  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  clear() {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this._changed();
  }
  _changed() { if (this.onChange) this.onChange(); }
}
