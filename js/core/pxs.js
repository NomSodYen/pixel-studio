// Project file (.pxs) and backup (.pxs-backup) formats. No DOM, no deps.
import { PixelImage } from './image.js';
import { SHEET } from './sheet-spec.js';
import { HOME_FRAME, isFrameKey, createCharacter, makeCharLayer, isCharacter, isEmptyData, parseFrameKey } from './anim.js';
import { TH } from '../ui/strings-th.js'; // plain data, no DOM: Thai text lives only in strings-th.js

const E = TH.pxs;

export class PxsError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PxsError';
  }
}

const MAX_SIZE = 256;
const CHUNK = 0x8000;

function bytesToBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(s);
}

function base64ToUint32(text, expectedBytes) {
  let bin;
  try {
    bin = atob(text);
  } catch {
    throw new PxsError(E.badData);
  }
  if (bin.length !== expectedBytes) throw new PxsError(E.badData);
  const out = new Uint32Array(expectedBytes / 4);
  const view = new Uint8Array(out.buffer);
  for (let i = 0; i < bin.length; i++) view[i] = bin.charCodeAt(i);
  return out;
}

const CEL_PIXELS = SHEET.frame * SHEET.frame;

// Cel codec: base64 of little-endian uint32 pairs (count, value) covering the pixels in order.
export function encodeCel(data) {
  const pairs = [];
  let i = 0;
  while (i < data.length) {
    let j = i + 1;
    while (j < data.length && data[j] === data[i]) j++;
    pairs.push(j - i, data[i]);
    i = j;
  }
  const out = Uint32Array.from(pairs);
  return bytesToBase64(new Uint8Array(out.buffer));
}

export function decodeCel(text) {
  let bin;
  try {
    bin = atob(text);
  } catch {
    throw new PxsError(E.badData);
  }
  if (bin.length === 0 || bin.length % 8 !== 0) throw new PxsError(E.badData);
  const pairs = new Uint32Array(bin.length / 4);
  const view = new Uint8Array(pairs.buffer);
  for (let i = 0; i < bin.length; i++) view[i] = bin.charCodeAt(i);
  const out = new Uint32Array(CEL_PIXELS);
  let pos = 0;
  for (let i = 0; i < pairs.length; i += 2) {
    const n = pairs[i];
    if (n === 0 || pos + n > CEL_PIXELS) throw new PxsError(E.badData);
    out.fill(pairs[i + 1], pos, pos + n);
    pos += n;
  }
  if (pos !== CEL_PIXELS) throw new PxsError(E.badData);
  return out;
}

function layerMeta(L) {
  return { id: L.id, name: L.name, visible: L.visible, locked: L.locked, opacity: L.opacity };
}

// The version-2 object without cels.
export function characterMeta(doc) {
  return {
    format: 'pxs',
    version: 2,
    kind: 'character',
    id: doc.id,
    name: doc.name,
    w: doc.w,
    h: doc.h,
    active: doc.active,
    frame: doc.frame,
    gameId: doc.gameId,
    sheet: {
      template: doc.sheet.template,
      dirMode: doc.sheet.dirMode,
      unlinked: [...doc.sheet.unlinked],
      drafts: [...doc.sheet.drafts],
    },
    layers: doc.layers.map(layerMeta),
  };
}

function characterToObject(doc) {
  const o = characterMeta(doc);
  o.layers.forEach((m, i) => {
    m.cels = {};
    for (const [key, img] of doc.layers[i].cels) {
      if (!isEmptyData(img.data)) m.cels[key] = encodeCel(img.data);
    }
  });
  return o;
}

// One cel record is valid when its layer is in the doc, its frame key belongs to the template and its
// data is a full Uint32Array. `ck` is 'layerId|frameKey': a frame key never contains '|' but a layer id
// may, so the split is at the LAST bar. `layerIds` is anything with .has(). Shared with storage.js.
export function isValidCel(template, layerIds, ck, data) {
  const bar = ck.lastIndexOf('|');
  return bar > 0 && layerIds.has(ck.slice(0, bar)) && isFrameKey(template, ck.slice(bar + 1))
    && data instanceof Uint32Array && data.length === CEL_PIXELS;
}

// cels: Map<'layerId|frameKey', Uint32Array(1024)>. Runs every validity check.
export function characterFromMeta(meta, cels) {
  if (!meta || typeof meta !== 'object' || meta.format !== 'pxs') throw new PxsError(E.notPxs);
  if (meta.version !== 2 || meta.kind !== 'character') throw new PxsError(E.newer);
  if (meta.w !== SHEET.frame || meta.h !== SHEET.frame) throw new PxsError(E.size);
  if (!Array.isArray(meta.layers) || meta.layers.length === 0) throw new PxsError(E.noLayers);
  const sh = meta.sheet;
  if (!sh || typeof sh !== 'object' || !Object.hasOwn(SHEET.templates, sh.template) || !['mirror', 'all8'].includes(sh.dirMode)) {
    throw new PxsError(E.badData);
  }
  const doc = createCharacter({
    name: typeof meta.name === 'string' ? meta.name : 'Untitled',
    template: sh.template,
    dirMode: sh.dirMode,
  });
  if (typeof meta.id === 'string') doc.id = meta.id;
  doc.gameId = typeof meta.gameId === 'string' ? meta.gameId : '';
  doc.layers = meta.layers.map((L) => {
    if (!L || typeof L !== 'object') throw new PxsError(E.badData);
    const opacity = typeof L.opacity === 'number' && L.opacity >= 0 && L.opacity <= 1 ? L.opacity : 1;
    const layer = makeCharLayer(doc, typeof L.name === 'string' ? L.name : '', {
      id: typeof L.id === 'string' ? L.id : undefined,
      visible: L.visible !== false,
      locked: L.locked === true,
      opacity,
    });
    return layer;
  });
  const byId = new Map(doc.layers.map((L) => [L.id, L]));
  const usedDirs = new Set();
  for (const [ck, data] of cels) {
    if (!isValidCel(sh.template, byId, ck, data)) throw new PxsError(E.badData);
    const bar = ck.lastIndexOf('|');
    const layer = byId.get(ck.slice(0, bar));
    const key = ck.slice(bar + 1);
    if (isEmptyData(data)) continue;
    layer.cels.set(key, new PixelImage(SHEET.frame, SHEET.frame, data.slice()));
    usedDirs.add(parseFrameKey(key).dir);
  }
  const unlinked = new Set(
    (Array.isArray(sh.unlinked) ? sh.unlinked : []).filter((d) => typeof d === 'string' && Object.hasOwn(SHEET.mirror, d)),
  );
  // Never hide pixels: a mirror target that holds cels of its own is loaded as unlinked.
  if (sh.dirMode === 'mirror') for (const d of usedDirs) if (Object.hasOwn(SHEET.mirror, d)) unlinked.add(d);
  doc.sheet.unlinked = SHEET.dirs.filter((d) => unlinked.has(d));
  doc.sheet.drafts = (Array.isArray(sh.drafts) ? sh.drafts : []).filter((k) => isFrameKey(sh.template, k));
  const a = Number.isInteger(meta.active) ? meta.active : 0;
  doc.active = Math.max(0, Math.min(doc.layers.length - 1, a));
  doc.frame = isFrameKey(sh.template, meta.frame) ? meta.frame : HOME_FRAME;
  return doc;
}

function objectToCharacter(o) {
  if (o.kind !== 'character') throw new PxsError(E.newer);
  if (o.w !== SHEET.frame || o.h !== SHEET.frame) throw new PxsError(E.size);
  const cels = new Map();
  const layers = Array.isArray(o.layers) ? o.layers : [];
  const metaLayers = layers.map((L) => {
    if (!L || typeof L !== 'object') throw new PxsError(E.badData);
    const id = typeof L.id === 'string' ? L.id : crypto.randomUUID();
    if (L.cels !== undefined && (!L.cels || typeof L.cels !== 'object' || Array.isArray(L.cels))) throw new PxsError(E.badData);
    for (const [key, text] of Object.entries(L.cels || {})) {
      if (typeof text !== 'string') throw new PxsError(E.badData);
      cels.set(`${id}|${key}`, decodeCel(text));
    }
    const { cels: _skip, ...rest } = L;
    return { ...rest, id };
  });
  return characterFromMeta({ ...o, layers: metaLayers }, cels);
}

function docToObject(doc) {
  if (isCharacter(doc)) return characterToObject(doc);
  return {
    format: 'pxs',
    version: 1,
    id: doc.id,
    name: doc.name,
    w: doc.w,
    h: doc.h,
    active: doc.active,
    layers: doc.layers.map((L) => ({
      id: L.id,
      name: L.name,
      visible: L.visible,
      locked: L.locked,
      opacity: L.opacity,
      data: bytesToBase64(new Uint8Array(L.img.data.buffer, L.img.data.byteOffset, L.img.data.byteLength)),
    })),
  };
}

function objectToDoc(o) {
  if (!o || typeof o !== 'object' || o.format !== 'pxs') {
    throw new PxsError(E.notPxs);
  }
  if (typeof o.version !== 'number' || o.version > 2) {
    throw new PxsError(E.newer);
  }
  if (o.version === 2) return objectToCharacter(o);
  const { w, h } = o;
  const okSize = (n) => Number.isInteger(n) && n >= 1 && n <= MAX_SIZE;
  if (!okSize(w) || !okSize(h)) throw new PxsError(E.size);
  if (!Array.isArray(o.layers) || o.layers.length === 0) throw new PxsError(E.noLayers);
  const layers = o.layers.map((L) => {
    if (!L || typeof L.data !== 'string') throw new PxsError(E.badData);
    const opacity = typeof L.opacity === 'number' && L.opacity >= 0 && L.opacity <= 1 ? L.opacity : 1;
    return {
      id: typeof L.id === 'string' ? L.id : crypto.randomUUID(),
      name: typeof L.name === 'string' ? L.name : '',
      visible: L.visible !== false,
      locked: L.locked === true,
      opacity,
      img: new PixelImage(w, h, base64ToUint32(L.data, w * h * 4)),
    };
  });
  const a = Number.isInteger(o.active) ? o.active : 0;
  return {
    id: typeof o.id === 'string' ? o.id : crypto.randomUUID(),
    name: typeof o.name === 'string' ? o.name : 'Untitled',
    w,
    h,
    layers,
    active: Math.max(0, Math.min(layers.length - 1, a)),
  };
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new PxsError(E.notPxs);
  }
}

export function serializeDoc(doc) {
  return JSON.stringify(docToObject(doc));
}

export function parseJsonText(text) {
  return parseJson(text);
}

export function parseDoc(text) {
  return objectToDoc(parseJson(text));
}

export function serializeBackup(entries) {
  return JSON.stringify({
    format: 'pxs-backup',
    version: 1,
    createdAt: Date.now(),
    projects: entries.map((e) => ({ updatedAt: e.updatedAt, doc: docToObject(e.doc) })),
  });
}

export function parseBackup(text) {
  return parseBackupObject(parseJson(text));
}

export function parseDocObject(o) {
  return objectToDoc(o);
}

export function parseBackupObject(o) {
  if (!o || typeof o !== 'object' || o.format !== 'pxs-backup') {
    throw new PxsError(E.notBackup);
  }
  if (typeof o.version !== 'number' || o.version > 1) {
    throw new PxsError(E.newer);
  }
  if (!Array.isArray(o.projects)) throw new PxsError(E.badBackup);
  const projects = [];
  const skipped = [];
  o.projects.forEach((p, index) => {
    try {
      if (!p || typeof p !== 'object' || typeof p.updatedAt !== 'number') throw new PxsError(E.badBackup);
      projects.push({ doc: objectToDoc(p.doc), updatedAt: p.updatedAt });
    } catch (e) {
      const name = p && p.doc && typeof p.doc.name === 'string' ? p.doc.name : '';
      skipped.push({ index, name, reason: e instanceof PxsError ? e.message : E.badBackup });
    }
  });
  return { projects, skipped };
}
