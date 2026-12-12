// Game export: one 192x1280 strip per character (rows = pose x 8 + direction) plus the metadata the PC script
// (tools/place_zombie.py) reads. Pure: no DOM, no storage.
import { PixelImage } from './image.js';
import { SHEET } from './sheet-spec.js';
import { frameImage, frameKey, framesIn, linkSource } from './anim.js';
import { BUILD } from '../version.js';

export const STRIP_W = SHEET.frame * SHEET.cols;
export const STRIP_H = SHEET.frame * SHEET.anims.length * SHEET.dirs.length;

export const validGameId = (id) => typeof id === 'string' && /^[a-z][a-z0-9_]{0,31}$/.test(id);

// The id to offer in the dialog: the saved one, else the lower-cased name when that is already valid.
export function suggestGameId(name, gameId) {
  if (validGameId(gameId)) return gameId;
  const n = String(name ?? '').toLowerCase();
  return validGameId(n) ? n : '';
}

export function gameStrip(doc) {
  const strip = new PixelImage(STRIP_W, STRIP_H);
  const F = SHEET.frame;
  SHEET.anims.forEach((anim, ai) => {
    SHEET.dirs.forEach((dir, di) => {
      const row = ai * SHEET.dirs.length + di;
      for (let index = 0; index < framesIn(doc.sheet.template, anim); index++) {
        const cell = frameImage(doc, frameKey(anim, dir, index), { useOpacity: false });
        for (let y = 0; y < F; y++) {
          const from = y * F;
          strip.data.set(cell.data.subarray(from, from + F), (row * F + y) * STRIP_W + index * F);
        }
      }
    });
  });
  return strip;
}

// entries: [{ doc, id }]
export function buildGameSheet(entries) {
  const img = new PixelImage(STRIP_W * entries.length, STRIP_H);
  const strips = [];
  entries.forEach(({ doc, id }, i) => {
    const s = gameStrip(doc);
    for (let y = 0; y < STRIP_H; y++) img.data.set(s.data.subarray(y * STRIP_W, (y + 1) * STRIP_W), y * img.w + i * STRIP_W);
    const frames = {};
    for (const anim of SHEET.anims) frames[anim] = framesIn(doc.sheet.template, anim);
    strips.push({
      id,
      name: doc.name,
      template: doc.sheet.template,
      x: i * STRIP_W,
      frames,
      mirrored: SHEET.dirs.filter((d) => linkSource(doc, d) !== null),
    });
  });
  const rows = [];
  for (const anim of SHEET.anims) for (const dir of SHEET.dirs) rows.push(`${anim}_${dir}`);
  const meta = {
    format: 'pixel-studio-sheet',
    version: 1,
    app: BUILD,
    frame: SHEET.frame,
    cols: SHEET.cols,
    origin: [...SHEET.origin],
    dirs: [...SHEET.dirs],
    anims: [...SHEET.anims],
    rows,
    strips,
  };
  return { img, meta };
}

// PNG tEXt is Latin-1, so every character above 0x7E becomes \uXXXX (still valid JSON).
export function metaText(meta) {
  return JSON.stringify(meta).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

export function gameFileName(entries, date = new Date()) {
  if (entries.length === 1) return `${entries[0].id}.png`;
  const p = (n) => String(n).padStart(2, '0');
  return `pixel-studio-game-${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}.png`;
}
