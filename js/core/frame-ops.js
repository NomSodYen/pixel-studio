// Frame operations for character docs. Each function mutates the doc and returns
// {patch, blocked?, moved?, skipped?}; the caller pushes `patch` as one undo step.
// All ops act on every layer (hidden and locked included). No DOM.
import { flipH } from './image.js';
import { SHEET } from './sheet-spec.js';
import {
  frameKey, parseFrameKey, poseKeys, peekCel, setCelData, isEmptyData, isLinkedFrame, linkSource, frameImage,
} from './anim.js';

const F = SHEET.frame;
const FEET_ROW = SHEET.origin[1];

// changes: [{layer, frame, after: Uint32Array|null}]. Applies them, drops no-ops, and builds the patch.
function commit(doc, changes, { frameAfter = doc.frame, sheetAfter = null } = {}) {
  const frameBefore = doc.frame;
  const sheetBefore = sheetAfter ? { dirMode: doc.sheet.dirMode, unlinked: [...doc.sheet.unlinked] } : null;
  const out = [];
  for (const { layer, frame, after } of changes) {
    const cur = peekCel(layer, frame);
    const before = cur ? cur.data.slice() : null;
    const next = after && !isEmptyData(after) ? after.slice() : null;
    if (!sameData(before, next)) out.push({ layerId: layer.id, frame, before, after: next });
  }
  if (!out.length && !sheetAfter && frameAfter === frameBefore) return null;
  for (const c of out) {
    const layer = doc.layers.find((l) => l.id === c.layerId);
    setCelData(layer, c.frame, c.after);
  }
  const patch = { type: 'cels', changes: out, frameBefore, frameAfter };
  if (sheetAfter) {
    doc.sheet.dirMode = sheetAfter.dirMode;
    doc.sheet.unlinked = [...sheetAfter.unlinked];
    patch.sheetBefore = sheetBefore;
    patch.sheetAfter = { dirMode: sheetAfter.dirMode, unlinked: [...sheetAfter.unlinked] };
  }
  doc.frame = frameAfter;
  return patch;
}

function sameData(a, b) {
  if (!a || !b) return (!a || isEmptyData(a)) && (!b || isEmptyData(b));
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const dataOf = (layer, key) => {
  const c = peekCel(layer, key);
  return c ? c.data : null;
};

export function copyPrevFrame(doc) {
  if (isLinkedFrame(doc, doc.frame)) return { patch: null, blocked: 'linked' };
  const k = parseFrameKey(doc.frame);
  if (k.index === 0) return { patch: null, blocked: 'first' };
  const src = frameKey(k.anim, k.dir, k.index - 1);
  const changes = doc.layers.map((layer) => ({ layer, frame: doc.frame, after: dataOf(layer, src) }));
  return { patch: commit(doc, changes) };
}

export function swapFrame(doc, delta) {
  if (isLinkedFrame(doc, doc.frame)) return { patch: null, blocked: 'linked' };
  const k = parseFrameKey(doc.frame);
  const n = k.index + delta;
  if (n < 0) return { patch: null, blocked: 'first' };
  if (n >= poseKeys(doc.sheet.template, k.anim, k.dir).length) return { patch: null, blocked: 'last' };
  const other = frameKey(k.anim, k.dir, n);
  const changes = [];
  for (const layer of doc.layers) {
    const a = dataOf(layer, doc.frame), b = dataOf(layer, other);
    changes.push({ layer, frame: doc.frame, after: b ? b.slice() : null });
    changes.push({ layer, frame: other, after: a ? a.slice() : null });
  }
  return { patch: commit(doc, changes, { frameAfter: other }) };
}

export function clearFrame(doc) {
  if (isLinkedFrame(doc, doc.frame)) return { patch: null, blocked: 'linked' };
  const patch = commit(doc, doc.layers.map((layer) => ({ layer, frame: doc.frame, after: null })));
  return patch ? { patch } : { patch: null, blocked: 'empty' };
}

export function opaqueBounds(img) {
  let minX = F, minY = F, maxX = -1, maxY = -1;
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      if ((img.data[y * img.w + x] >>> 24) === 0) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return maxX < 0 ? null : { minX, minY, maxX, maxY };
}

export function feetOffset({ minX, maxX, maxY }) {
  return { dx: Math.trunc((F - 1 - minX - maxX) / 2) || 0, dy: FEET_ROW - maxY };
}

// Shifted copy of a cel, or null when an opaque pixel would leave the frame.
function shifted(data, dx, dy) {
  const out = new Uint32Array(F * F);
  for (let y = 0; y < F; y++) {
    for (let x = 0; x < F; x++) {
      const c = data[y * F + x];
      if (c === 0) continue;
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= F || ny >= F) {
        if ((c >>> 24) !== 0) return null;
        continue;
      }
      out[ny * F + nx] = c;
    }
  }
  return out;
}

export function alignFeet(doc, { wholePose = false } = {}) {
  if (isLinkedFrame(doc, doc.frame)) return { patch: null, blocked: 'linked' };
  const k = parseFrameKey(doc.frame);
  const keys = wholePose ? poseKeys(doc.sheet.template, k.anim, k.dir) : [doc.frame];
  const boxes = new Map();
  for (const key of keys) {
    const b = opaqueBounds(frameImage(doc, key));
    if (b) boxes.set(key, b);
  }
  let poseDx = 0;
  if (wholePose && boxes.size) {
    const u = { minX: F, maxX: -1, maxY: 0 };
    for (const b of boxes.values()) {
      u.minX = Math.min(u.minX, b.minX);
      u.maxX = Math.max(u.maxX, b.maxX);
    }
    poseDx = feetOffset(u).dx;
  }
  const changes = [];
  let moved = 0, skipped = 0;
  for (const [key, b] of boxes) {
    const { dx: ownDx, dy } = feetOffset(b);
    const dx = wholePose ? poseDx : ownDx;
    if (dx === 0 && dy === 0) continue;
    const next = [];
    let ok = true;
    for (const layer of doc.layers) {
      const d = dataOf(layer, key);
      if (!d) continue;
      const s = shifted(d, dx, dy);
      if (!s) { ok = false; break; }
      next.push({ layer, frame: key, after: s });
    }
    if (!ok) { skipped++; continue; }
    changes.push(...next);
    moved++;
  }
  return { patch: changes.length ? commit(doc, changes) : null, moved, skipped };
}

// Own-cel changes that write flipH(source) into every frame of `dir` that has pixels.
function materialise(doc, dir, src) {
  const changes = [];
  for (const anim of SHEET.anims) {
    for (const key of poseKeys(doc.sheet.template, anim, dir)) {
      const sk = frameKey(anim, src, parseFrameKey(key).index);
      for (const layer of doc.layers) {
        const s = peekCel(layer, sk);
        if (s && !isEmptyData(s.data)) changes.push({ layer, frame: key, after: flipH(s).data });
      }
    }
  }
  return changes;
}

export function unlinkDir(doc, dir) {
  const src = linkSource(doc, dir);
  if (!src) return { patch: null, blocked: 'mode' };
  const sheetAfter = { dirMode: doc.sheet.dirMode, unlinked: [...doc.sheet.unlinked, dir] };
  return { patch: commit(doc, materialise(doc, dir, src), { sheetAfter }) };
}

function dirHasPixels(doc, dir) {
  for (const layer of doc.layers) {
    for (const [key, c] of layer.cels) {
      if (parseFrameKey(key)?.dir === dir && !isEmptyData(c.data)) return true;
    }
  }
  return false;
}

export function setDirMode(doc, mode) {
  if (doc.sheet.dirMode === mode) return { patch: null };
  const targets = Object.keys(SHEET.mirror);
  if (mode === 'all8') {
    const changes = [];
    for (const dir of targets) {
      const src = linkSource(doc, dir);
      if (src) changes.push(...materialise(doc, dir, src));
    }
    return { patch: commit(doc, changes, { sheetAfter: { dirMode: 'all8', unlinked: [] } }) };
  }
  const unlinked = targets.filter((dir) => dirHasPixels(doc, dir));
  return { patch: commit(doc, [], { sheetAfter: { dirMode: 'mirror', unlinked } }) };
}
