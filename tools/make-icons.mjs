// Dev-only: draws the app icons (paint pot + 5-step ramp on a bunker tile) with headless Chromium.
// Usage: node tools/make-icons.mjs   -> icons/icon-192.png, icon-512.png, icon-512-maskable.png, apple-touch-icon.png
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../icons');
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const made = await page.evaluate(() => {
  // 32x32 icon-pixel grid. Colours are the app's own tokens (docs/ui-design-r1.md).
  const C = {
    bunker: '#20241b', hi: '#485038', lo: '#12150e', chalk: '#ebe6cc',
    lantern: '#f2b33d', lanternHi: '#ffd98a', lanternLo: '#b9831a', lanternDeep: '#7a5712',
    ramp: ['#5c3d0a', '#a06f14', '#f2b33d', '#ffd98a', '#fff0c4'],
  };
  // motif: list of [x, y, w, h, colour] in grid cells (motif spans cols 3..27, rows 4..27)
  const motif = [];
  const r = (x, y, w, h, c) => motif.push([x, y, w, h, c]);
  // handle (arc over the pot)
  r(6, 5, 8, 1, C.chalk); r(5, 6, 1, 3, C.chalk); r(14, 6, 1, 3, C.chalk);
  // rim + paint surface
  r(3, 9, 14, 1, C.lanternHi); r(3, 10, 14, 2, C.lantern);
  r(5, 10, 10, 1, C.lanternDeep); r(6, 11, 8, 1, C.lanternDeep);
  // body
  r(4, 12, 12, 14, C.lantern);
  r(4, 12, 2, 14, C.lanternHi);           // lit left edge
  r(14, 12, 2, 14, C.lanternLo);          // shaded right edge
  r(4, 25, 12, 1, C.lanternLo);           // base shade
  r(7, 16, 4, 4, C.lanternDeep);          // label window
  r(8, 17, 2, 2, C.lanternHi);
  r(4, 26, 12, 1, C.lo);                  // contact shadow row
  // 5-step ramp staircase (current step = middle, chalk underline)
  const heights = [4, 7, 10, 13, 16];
  heights.forEach((h, i) => r(18 + i * 2, 26 - h, 2, h, C.ramp[i]));
  r(22, 26, 2, 1, C.chalk);               // marks the current step

  function draw(size, { maskable }) {
    const cv = document.createElement('canvas');
    cv.width = cv.height = size;
    const g = cv.getContext('2d');
    g.imageSmoothingEnabled = false;
    g.fillStyle = C.bunker;
    g.fillRect(0, 0, size, size);
    const cell = size / 32;
    const px = (x, y, w, h, c, k = cell, ox = 0, oy = 0) => {
      g.fillStyle = c;
      const x0 = Math.round(ox + x * k), y0 = Math.round(oy + y * k);
      g.fillRect(x0, y0, Math.round(ox + (x + w) * k) - x0, Math.round(oy + (y + h) * k) - y0);
    };
    if (!maskable) { // 1 icon-pixel bevel
      px(0, 0, 32, 1, C.hi); px(0, 0, 1, 32, C.hi);
      px(0, 31, 32, 1, C.lo); px(31, 0, 1, 32, C.lo);
    }
    // maskable: motif at 60% width centred (inside the 80% safe circle); normal: full grid (~10% pad)
    const kk = maskable ? Math.floor(size * 0.6 / 24) : cell;
    const ox = maskable ? Math.round((size - 24 * kk) / 2 - 3 * kk) : 0;
    const oy = maskable ? Math.round((size - 24 * kk) / 2 - 4 * kk) : 0;
    for (const [x, y, w, h, c] of motif) px(x, y, w, h, c, kk, ox, oy);
    return cv.toDataURL('image/png');
  }
  return {
    'icon-192.png': draw(192, {}), 'icon-512.png': draw(512, {}),
    'apple-touch-icon.png': draw(180, {}), 'icon-512-maskable.png': draw(512, { maskable: true }),
  };
});
for (const [name, url] of Object.entries(made)) {
  fs.writeFileSync(path.join(OUT, name), Buffer.from(url.split(',')[1], 'base64'));
  console.log('wrote', name);
}
await browser.close();
