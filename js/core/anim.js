// Character model: 5 poses x 8 directions of 32x32 frames sharing one set of layers.
// Each layer holds one cel (PixelImage) per frame key. No DOM. Imports only image.js and sheet-spec.js
// (doc.js imports this file, so this file must never import doc.js).
// A character doc must never be copied with {...doc}: the layer accessors are bound to the doc object.
import { PixelImage, flipH, compositeImages } from './image.js';
import { SHEET } from './sheet-spec.js';

export const HOME_FRAME = 'idle/down/0';

export function frameKey(anim, dir, index) {
  return `${anim}/${dir}/${index}`;
}

export function parseFrameKey(key) {
  if (typeof key !== 'string') return null;
  const p = key.split('/');
  if (p.length !== 3 || !/^\d+$/.test(p[2]) || String(Number(p[2])) !== p[2]) return null;
  return { anim: p[0], dir: p[1], index: Number(p[2]) };
}

export function framesIn(template, anim) {
  const t = SHEET.templates[template];
  return t && t[anim] ? t[anim].frames : 0;
}

export function isFrameKey(template, key) {
  const k = parseFrameKey(key);
  if (!k || !SHEET.anims.includes(k.anim) || !SHEET.dirs.includes(k.dir)) return false;
  return k.index < framesIn(template, k.anim);
}

export function poseKeys(template, anim, dir) {
  const out = [];
  for (let i = 0; i < framesIn(template, anim); i++) out.push(frameKey(anim, dir, i));
  return out;
}

// Game order: direction, then pose, then index.
export function frameKeys(template) {
  const out = [];
  for (const dir of SHEET.dirs) for (const anim of SHEET.anims) out.push(...poseKeys(template, anim, dir));
  return out;
}

export function isCharacter(doc) {
  return !!doc && doc.kind === 'character';
}

export function createCharacter({ name = 'Untitled', template = 'human', dirMode = 'mirror' } = {}) {
  const doc = {
    id: crypto.randomUUID(),
    name,
    kind: 'character',
    w: SHEET.frame,
    h: SHEET.frame,
    layers: [],
    active: 0,
    frame: HOME_FRAME,
    gameId: '',
    sheet: { template, dirMode, unlinked: [], drafts: [] },
  };
  doc.layers.push(makeCharLayer(doc, 'เลเยอร์ 1'));
  return doc;
}

export function isEmptyData(data) {
  for (let i = 0; i < data.length; i++) if (data[i] !== 0) return false;
  return true;
}

export function linkSource(doc, dir) {
  const s = doc.sheet;
  if (s.dirMode !== 'mirror' || !Object.hasOwn(SHEET.mirror, dir) || s.unlinked.includes(dir)) return null;
  return SHEET.mirror[dir];
}

export function isLinkedFrame(doc, key) {
  const k = parseFrameKey(key);
  return !!k && linkSource(doc, k.dir) !== null;
}

export function peekCel(layer, key) {
  return layer.cels.get(key) || null;
}

export function ownCel(layer, key) {
  let c = layer.cels.get(key);
  if (!c) {
    c = new PixelImage(SHEET.frame, SHEET.frame);
    layer.cels.set(key, c);
  }
  return c;
}

export function setCelData(layer, key, data) {
  if (data === null) {
    layer.cels.delete(key);
    return;
  }
  ownCel(layer, key).data.set(data);
}

// The cel to show for a frame, links resolved. Never creates a cel; null when missing or empty.
export function resolvedCel(doc, layer, key) {
  const k = parseFrameKey(key);
  const src = k && linkSource(doc, k.dir);
  if (src) {
    const s = peekCel(layer, frameKey(k.anim, src, k.index));
    return s && !isEmptyData(s.data) ? flipH(s) : null;
  }
  const c = peekCel(layer, key);
  return c && !isEmptyData(c.data) ? c : null;
}

export function makeCharLayer(doc, name, props = {}) {
  const layer = {
    id: props.id || crypto.randomUUID(),
    name,
    visible: props.visible ?? true,
    locked: props.locked ?? false,
    opacity: props.opacity ?? 1,
    cels: props.cels || new Map(),
  };
  Object.defineProperty(layer, 'img', {
    enumerable: false,
    configurable: true,
    get() {
      if (!isLinkedFrame(doc, doc.frame)) return ownCel(layer, doc.frame);
      return resolvedCel(doc, layer, doc.frame) || new PixelImage(SHEET.frame, SHEET.frame);
    },
  });
  Object.defineProperty(layer, 'frameKey', { enumerable: false, configurable: true, get: () => doc.frame });
  Object.defineProperty(layer, 'readOnly', {
    enumerable: false,
    configurable: true,
    get: () => isLinkedFrame(doc, doc.frame),
  });
  return layer;
}

export function frameImage(doc, key, { useOpacity = false } = {}) {
  const parts = [];
  for (const L of doc.layers) {
    if (!L.visible) continue;
    const img = resolvedCel(doc, L, key);
    if (img) parts.push({ img, alpha: useOpacity ? L.opacity : 1 });
  }
  return compositeImages(doc.w, doc.h, parts);
}

export function setFrame(doc, key) {
  if (!isFrameKey(doc.sheet.template, key)) return false;
  doc.frame = key;
  return true;
}

export function prevFrameKey(doc, key) {
  const k = parseFrameKey(key);
  if (!k) return null;
  if (k.index > 0) return frameKey(k.anim, k.dir, k.index - 1);
  const t = SHEET.templates[doc.sheet.template];
  if (!t[k.anim].loop) return null;
  return frameKey(k.anim, k.dir, t[k.anim].frames - 1);
}

export function cellState(doc, key) {
  if (isLinkedFrame(doc, key)) return 'mirrored';
  if (doc.sheet.drafts.includes(key)) return 'draft';
  for (const L of doc.layers) {
    const c = peekCel(L, key);
    if (c && !isEmptyData(c.data)) return 'drawn';
  }
  return 'empty';
}
