// Browser side of export / backup / restore: PNG encoding, share-or-download, the file picker,
// lastBackupAt bookkeeping. The pure decisions live in core/files.js.
import { flatten } from '../core/doc.js';
import { isCharacter, parseFrameKey } from '../core/anim.js';
import { buildGameSheet, metaText, gameFileName } from '../core/sheet-export.js';
import { scaleNearest, exportFileName, backupFileName, planRestore, safeFileName } from '../core/files.js';
import { serializeBackup, parseBackupObject, parseDocObject, parseJsonText } from '../core/pxs.js';
import { encodePng, hasCompression } from '../core/png.js';
import { TH } from './strings-th.js';

const LAST_KEY = 'ps.lastBackupAt';

export function getLastBackupAt() {
  try {
    const v = Number(localStorage.getItem(LAST_KEY));
    return Number.isFinite(v) && v > 0 ? v : undefined;
  } catch { return undefined; }
}
export function setLastBackupAt(t = Date.now()) {
  try { localStorage.setItem(LAST_KEY, String(t)); } catch { /* storage blocked */ }
}

function canvasOf(img) {
  const cv = document.createElement('canvas');
  cv.width = img.w;
  cv.height = img.h;
  cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data.buffer.slice(0)), img.w, img.h), 0, 0);
  return cv;
}

// Flattened visible layers at an integer scale. The scaling is done on the pixel data itself
// (integer blocks), so no browser filtering can blur it.
export async function renderPngBlob(doc, scale = 1) {
  const img = scaleNearest(flatten(doc, { useOpacity: false }), scale);
  if (hasCompression()) {
    // exact bytes, no canvas (a canvas premultiplies alpha and would alter semi-transparent pixels)
    try { return new Blob([await encodePng(img)], { type: 'image/png' }); } catch { /* fall back */ }
  }
  return new Promise((resolve, reject) => {
    canvasOf(img).toBlob((b) => (b ? resolve(b) : reject(new Error('png encode failed'))), 'image/png');
  });
}

// Share sheet when the browser can share this file (iPad), else a normal download.
// Resolves 'shared' | 'downloaded' | 'cancelled'.
export async function deliver(blob, filename) {
  const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
  if (navigator.canShare && navigator.share && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename });
      return 'shared';
    } catch (err) {
      if (err && err.name === 'AbortError') return 'cancelled';
      // NotAllowedError (user gesture expired after slow work) etc.: fall through to a download
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.hidden = true;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return 'downloaded';
}

// Image docs: <name>_<w>x<h>[_<k>x].png. Character docs: <name>_<anim>_<dir>_<index>_32x32[_<k>x].png (the open frame).
export function pngFileName(doc, scale) {
  const k = isCharacter(doc) ? parseFrameKey(doc.frame) : null;
  if (!k) return exportFileName(doc.name, doc.w, doc.h, scale);
  return exportFileName(`${safeFileName(doc.name)}_${k.anim}_${k.dir}_${k.index}`, doc.w, doc.h, scale);
}

export async function exportPng(doc, scale) {
  const blob = await renderPngBlob(doc, scale);
  return deliver(blob, pngFileName(doc, scale));
}

// entries: [{ doc, id }] (character docs). One PNG with the metadata in a tEXt chunk. Throws without CompressionStream
// (a canvas cannot write the chunk); the caller shows a toast.
export async function exportGame(entries) {
  if (!hasCompression()) throw new Error('CompressionStream unavailable');
  const { img, meta } = buildGameSheet(entries);
  const png = await encodePng(img, { text: { 'pixel-studio': metaText(meta) } });
  return deliver(new Blob([png], { type: 'image/png' }), gameFileName(entries, new Date()));
}

// entries: [{ doc, updatedAt }]. Records lastBackupAt unless the user cancelled the share sheet.
export async function backupEntries(entries) {
  const blob = new Blob([serializeBackup(entries)], { type: 'application/octet-stream' });
  const how = await deliver(blob, backupFileName(new Date()));
  if (how !== 'cancelled') setLastBackupAt();
  return how;
}

// Parse a .pxsb backup or a single .pxs file into docs. Throws PxsError (Thai message) on bad files.
export function parseRestoreText(text) {
  const o = parseJsonText(text); // parsed once; the format field decides what it is
  if (o && typeof o === 'object' && o.format === 'pxs-backup') {
    const { projects, skipped } = parseBackupObject(o);
    return { docs: projects.map((p) => p.doc), skipped: skipped.length };
  }
  return { docs: [parseDocObject(o)], skipped: 0 };
}

// Import every good project; ids that already exist become copies. Returns { saved, skipped }.
export async function restoreFromText(text, store, makeThumb, extraIds = []) {
  const { docs, skipped } = parseRestoreText(text);
  const existing = [...(await store.listProjects()).map((p) => p.id), ...extraIds];
  const plan = planRestore(docs, existing, { newId: () => crypto.randomUUID(), suffix: TH.files.copySuffix });
  let saved = 0;
  let failed = 0;
  for (const { doc } of plan) {
    try {
      let thumb;
      try { thumb = makeThumb ? makeThumb(doc) : undefined; } catch { thumb = undefined; }
      await store.saveProject(doc, thumb);
      saved++;
    } catch { failed++; }
  }
  return { saved, skipped: skipped + failed };
}

export const RESTORE_MAX_BYTES = 50 * 1024 * 1024;

// One hidden file input shared by Home and the menu.
let input = null;
export function pickRestoreFile() {
  return new Promise((resolve) => {
    if (!input) {
      input = document.createElement('input');
      input.type = 'file';
      input.id = 'file-restore';
      // no `accept`: iOS greys out unknown extensions (.pxsb) in the Files picker. The content is validated anyway.
      input.hidden = true;
      document.body.appendChild(input);
    }
    const ac = new AbortController(); // whichever event fires first removes the other listener
    input.addEventListener('change', () => {
      const f = input.files && input.files[0];
      input.value = '';
      ac.abort();
      resolve(f || null);
    }, { signal: ac.signal });
    input.addEventListener('cancel', () => { ac.abort(); resolve(null); }, { signal: ac.signal });
    input.click();
  });
}
