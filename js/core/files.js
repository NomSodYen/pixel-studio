// Pure helpers for export / backup / restore (no DOM, unit-tested in Node).
import { PixelImage } from './image.js';

const BAD_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g;

// File-name safe version of a project name. Thai is kept; /\:*?"<>| are stripped.
export function safeFileName(name) {
  const s = String(name ?? '').replace(BAD_CHARS, '').trim();
  return s || 'pixel';
}

export function exportFileName(name, w, h, scale = 1) {
  return `${safeFileName(name)}_${w}x${h}${scale > 1 ? `_${scale}x` : ''}.png`;
}

export function backupFileName(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `pixel-studio-backup-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}.pxsb`;
}

export const BACKUP_EVERY_MS = 3 * 86400000;

// Remind when there is work to lose and no backup was ever made, or the last one is 3+ days old.
export function backupDue({ hasProjects, lastBackupAt, now = Date.now() }) {
  if (!hasProjects) return false;
  if (typeof lastBackupAt !== 'number' || !Number.isFinite(lastBackupAt)) return true;
  return now - lastBackupAt > BACKUP_EVERY_MS;
}

// Scale for the big "to look at" export: the longest side reaches about 2048 px (never below 8x),
// so Photos shrinks it to fit the screen instead of enlarging (and smoothing) a small image.
export const VIEW_EXPORT_PX = 2048;
export function viewScale(w, h) {
  return Math.max(8, Math.floor(VIEW_EXPORT_PX / Math.max(w, h, 1)));
}

// Exact integer upscale: every source pixel becomes a k x k block (no filtering).
export function scaleNearest(img, k) {
  if (!Number.isInteger(k) || k < 1) throw new RangeError('scale must be a positive integer');
  if (k === 1) return img.clone();
  const out = new PixelImage(img.w * k, img.h * k);
  const W = out.w;
  for (let y = 0; y < img.h; y++) {
    const row = y * k * W;
    for (let x = 0; x < img.w; x++) {
      const c = img.data[y * img.w + x];
      if (c === 0) continue;
      for (let dx = 0; dx < k; dx++) out.data[row + x * k + dx] = c;
    }
    for (let dy = 1; dy < k; dy++) out.data.copyWithin(row + dy * W, row, row + W);
  }
  return out;
}

const NAME_MAX = 32;

// Decide what to save for a restore: a project whose id already exists is imported as a copy
// (new id, name + suffix) so a restore never overwrites newer work.
export function planRestore(docs, existingIds, { newId, suffix }) {
  const taken = new Set(existingIds);
  return docs.map((doc) => {
    // an id with a bar would collide with another project's cel range ('X|Y' sits inside 'X|'), so it is re-issued
    if (!taken.has(doc.id) && !doc.id.includes('|')) {
      taken.add(doc.id);
      return { doc, copy: false };
    }
    const id = newId();
    taken.add(id);
    const name = doc.name.slice(0, Math.max(0, NAME_MAX - suffix.length)) + suffix;
    // A character doc's layer accessors are bound to the doc object, so it is never spread: rename in place.
    if (doc.kind === 'character') {
      doc.id = id;
      doc.name = name;
      doc.gameId = ''; // a copy must not export over the original's strip in the game
      return { doc, copy: true };
    }
    return { doc: { ...doc, id, name }, copy: true };
  });
}
