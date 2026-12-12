// End-to-end suite: every scenario on WebKit (iPad Pro 11 landscape) and Chromium (1366x768), headless.
// Usage: node tests/e2e/run.mjs   (npm run e2e). Starts tests/serve.mjs itself and stops it at the end.
import { chromium, webkit, devices } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { startServer } from '../serve.mjs';
import { parseBackup, serializeDoc } from '../../js/core/pxs.js';
import { createDoc } from '../../js/core/doc.js';
import { pen, touch, fire } from './pointer.mjs';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'out');
fs.mkdirSync(OUT, { recursive: true });
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-e2e-'));

const server = await startServer(0);
const base = `http://127.0.0.1:${server.port}`;
let failures = 0;
let passes = 0;
function check(label, cond, extra = '') {
  if (cond) passes++; else failures++;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${label}${!cond && extra ? ' ' + extra : ''}`);
}

const BROWSERS = [
  { tag: 'webkit', launcher: webkit, opts: { ...devices['iPad Pro 11 landscape'] } },
  { tag: 'chromium', launcher: chromium, opts: { viewport: { width: 1366, height: 768 } } },
];

// ---------- helpers ----------
async function open(b, { storage = true, url = `${base}/?test=1`, init = null, opts = null } = {}) {
  const browser = await b.launcher.launch({ headless: true });
  const ctx = await browser.newContext({ ...(opts || b.opts), acceptDownloads: true });
  if (init) await ctx.addInitScript(init);
  await ctx.addInitScript((storage) => {
    try { localStorage.setItem('ps.onboarded', '1'); } catch { /* ignore */ }
    if (!storage) IDBFactory.prototype.open = function () { throw new DOMException('blocked', 'SecurityError'); };
  }, storage);
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/storage unavailable/.test(m.text())) errors.push('console: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(url);
  await page.waitForFunction(() => window.__ps, null, { timeout: 10000 });
  return { browser, ctx, page, errors };
}

// Home -> งานใหม่ -> 32×32 -> สร้าง, all through the real UI.
async function createViaUi(page, name) {
  await page.locator('#btn-new').click();
  await page.locator('.new-sheet').waitFor();
  await page.locator('.preset[data-size="32"]').click();
  if (name) await page.locator('.new-sheet input[type="text"]').fill(name);
  await page.locator('.mbtn.primary').click();
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
}

// Set of "x,y" for pixels with alpha != 0 on one layer
const painted = (page, layer = 0) => page.evaluate((layer) => {
  const out = [];
  const img = window.__ps.doc.layers[layer].img;
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) if ((img.get(x, y) >>> 24) !== 0) out.push(`${x},${y}`);
  return out;
}, layer);
const viewOf = (page) => page.evaluate(() => ({ ...window.__ps.view.view }));
const line = (x0, x1, y) => Array.from({ length: x1 - x0 + 1 }, (_, i) => `${x0 + i},${y}`);
const same = (a, b) => a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');
const shot = (page, tag, name) => page.screenshot({ path: path.join(OUT, `${tag}-${name}.png`) });
const settle = (page) => page.waitForTimeout(600); // autosave debounce is 400 ms
const twoFingerTap = async (page) => { await page.waitForTimeout(350); return touch(page, [{ id: 21, path: [[-30, 0]] }, { id: 22, path: [[30, 0]] }]); }; // 350 ms: a tap right after pen activity is treated as palm

async function download(page, trigger) {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), trigger()]);
  const file = path.join(TMP, `${Date.now()}-${dl.suggestedFilename()}`);
  await dl.saveAs(file);
  return { name: dl.suggestedFilename(), file, text: fs.readFileSync(file, 'utf8') };
}

// ---------- scenarios ----------
async function s1(b) {
  console.log(`-- 1 create via UI, pen stroke, two-finger-tap undo (${b.tag})`);
  const { browser, page, errors } = await open(b);
  await createViaUi(page);
  check('project created through the UI is 32x32', (await page.evaluate(() => `${window.__ps.doc.w}x${window.__ps.doc.h}`)) === '32x32');
  await pen(page, [[4, 6], [12, 6]]);
  check('stroke painted exactly the line pixels', same(await painted(page), line(4, 12, 6)), JSON.stringify(await painted(page)));
  await twoFingerTap(page);
  check('two-finger tap undoes the stroke', (await painted(page)).length === 0);
  check('no console errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}

async function s2(b) {
  console.log(`-- 2 palm touch during a pen stroke (${b.tag})`);
  const { browser, page, errors } = await open(b);
  await page.evaluate(() => window.__ps.newProject({ w: 32, h: 32, name: 'palm' }));
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
  const before = await viewOf(page);
  const P = (type, x, y) => fire(page, { type, pointerType: 'pen', id: 7, px: x, py: y });
  const T = (type, cx, cy) => fire(page, { type, pointerType: 'touch', id: 31, cx, cy });
  await P('pointerdown', 4, 10);
  await T('pointerdown', 200, 150); // palm lands after the pen
  await P('pointermove', 8, 10);
  await T('pointermove', 260, 190);
  await P('pointermove', 12, 10);
  await T('pointermove', 340, 230);
  await P('pointerup', 12, 10);
  await T('pointerup', 340, 230);
  check('only the pen stroke pixels exist', same(await painted(page), line(4, 12, 10)), JSON.stringify(await painted(page)));
  check('view (zoom, pan) unchanged by the palm', JSON.stringify(await viewOf(page)) === JSON.stringify(before));
  check('palm made no extra undo step', (await page.evaluate(() => window.__ps.history.canUndo)) && (await twoFingerTap(page), (await painted(page)).length === 0));
  // control: the same touch drag with NO pen does move the view, so the check above is meaningful
  await touch(page, [{ id: 32, path: [[0, 0], [40, 30], [80, 60]] }]);
  const after = await viewOf(page);
  check('control: a lone finger drag does pan the view', after.panX !== before.panX || after.panY !== before.panY);
  check('no console errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}

async function s3(b) {
  console.log(`-- 3 autosave survives reload (${b.tag})`);
  const { browser, page, errors } = await open(b);
  await createViaUi(page, 'เก็บไว้');
  await pen(page, [[3, 3], [3, 15], [10, 15]]);
  const before = await painted(page);
  await settle(page);
  await page.reload();
  await page.waitForFunction(() => window.__ps && document.body.dataset.screen === 'home');
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 1);
  check('project is in the home list', (await page.locator('.card .card-name').allTextContents()).join() === 'เก็บไว้');
  await page.locator('.card-open').click();
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
  check('reopened project has the same pixels', before.length > 10 && same(await painted(page), before));
  check('no console errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}

async function s4(b) {
  console.log(`-- 4 layer add / delete and Ctrl+Z x2 (${b.tag})`);
  const { browser, page, errors } = await open(b);
  await createViaUi(page);
  await pen(page, [[2, 2], [8, 2]]); // A on layer 0
  await page.locator('#btn-layers').click();
  await page.locator('.lbtn.add').click();
  check('add layer: 2 layers, new one active', (await page.evaluate(() => `${window.__ps.doc.layers.length}/${window.__ps.doc.active}`)) === '2/1');
  await pen(page, [[2, 5], [8, 5]]); // B on layer 1
  check('B drawn on the new layer only', same(await painted(page, 1), line(2, 8, 5)) && same(await painted(page, 0), line(2, 8, 2)));
  await page.locator('.lbtn.del').click();
  check('delete layer: 1 layer, only A remains', (await page.evaluate(() => window.__ps.doc.layers.length)) === 1 && same(await painted(page, 0), line(2, 8, 2)));
  await page.keyboard.press('Control+z');
  check('undo 1: deleted layer is back with B', (await page.evaluate(() => window.__ps.doc.layers.length)) === 2 && same(await painted(page, 1), line(2, 8, 5)));
  await page.keyboard.press('Control+z');
  check('undo 2: B stroke undone, layer kept, A intact', (await page.evaluate(() => window.__ps.doc.layers.length)) === 2 && (await painted(page, 1)).length === 0 && same(await painted(page, 0), line(2, 8, 2)));
  check('no console errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}

async function s5(b) {
  console.log(`-- 5 storage failure: banner, drawing, backup download (${b.tag})`);
  const { browser, page, errors } = await open(b, { storage: false });
  check('editor opens directly in memory mode', (await page.evaluate(() => document.body.dataset.screen)) === 'editor' && (await page.evaluate(() => window.__ps.store)) === null);
  check('banner visible', await page.locator('#banner').isVisible());
  await pen(page, [[5, 5], [14, 5]]);
  check('drawing still works', same(await painted(page), line(5, 14, 5)));
  const dl = await download(page, () => page.locator('#banner .banner-btn').click());
  const { projects } = parseBackup(dl.text);
  check('download is a .pxsb backup', /\.pxsb$/.test(dl.name), dl.name);
  check('backup parses and holds the drawn pixels', projects.length === 1 && (() => {
    const img = projects[0].doc.layers[0].img;
    const got = [];
    for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) if ((img.get(x, y) >>> 24) !== 0) got.push(`${x},${y}`);
    return same(got, line(5, 14, 5));
  })());
  await shot(page, b.tag, 'banner');
  check('no console errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}

async function s6(b) {
  console.log(`-- 6 backup, delete, restore from file (${b.tag})`);
  const { browser, page, errors } = await open(b);
  await createViaUi(page, 'กู้คืนได้');
  await pen(page, [[6, 6], [6, 20], [18, 20]]);
  const before = await painted(page);
  await settle(page);
  await page.locator('#btn-home').click();
  await page.waitForFunction(() => document.body.dataset.screen === 'home' && document.querySelectorAll('.card').length === 1);
  const dl = await download(page, () => page.locator('#btn-backup').click());
  check('backup file produced', /\.pxsb$/.test(dl.name) && parseBackup(dl.text).projects.length === 1, dl.name);
  await page.locator('.card .card-more').click();
  await page.locator('.card-pop .pop-item.del').click();
  await page.locator('.mbtn.danger').click();
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 0);
  check('project deleted', (await page.locator('.card').count()) === 0);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), page.locator('#btn-restore').click()]);
  await chooser.setFiles(dl.file);
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 1);
  check('project back in the list', (await page.locator('.card .card-name').allTextContents()).join() === 'กู้คืนได้');
  await page.locator('.card-open').click();
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
  check('restored project has the same pixels', before.length > 10 && same(await painted(page), before));
  check('no console errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}

async function s7(b) {
  console.log(`-- 7 screenshots (${b.tag})`);
  const { browser, page, errors } = await open(b);
  await page.evaluate(() => window.__ps.newProject({ w: 32, h: 32, name: 'ภาพ' }));
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
  await pen(page, [[4, 4], [20, 12], [10, 24]]);
  await settle(page);
  await shot(page, b.tag, 'editor');
  await page.locator('#btn-layers').click();
  await page.locator('.lbtn.add').click();
  await page.waitForTimeout(300);
  await shot(page, b.tag, 'layers');
  await page.locator('#btn-layers').click();
  await page.locator('#btn-menu').click();
  await page.locator('.menu-pop').waitFor();
  await page.waitForTimeout(500); // drawer slide-out and popover animation
  await shot(page, b.tag, 'menu');
  await page.keyboard.press('Escape');
  await page.mouse.click(5, 5);
  await page.locator('#btn-home').click();
  await page.waitForFunction(() => document.body.dataset.screen === 'home' && document.querySelectorAll('.card').length === 1);
  await shot(page, b.tag, 'home');
  check('4 screenshots written', ['editor', 'layers', 'menu', 'home'].every((n) => fs.statSync(path.join(OUT, `${b.tag}-${n}.png`)).size > 2000));
  check('no console errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}


// ---------- final review wave ----------
const newEditor = async (page, name = 'x', w = 32, h = 32) => {
  await page.evaluate(([w, h, name]) => window.__ps.newProject({ w, h, name }), [w, h, name]);
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
};
const cap = (page, type, pointerType, id) => page.evaluate(([type, pointerType, id]) => {
  document.getElementById('workspace').dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType, bubbles: true }));
}, [type, pointerType, id]);
const gmOf = (page) => page.evaluate(() => { const g = window.__ps.input.gm; return { pen: g.penId, touches: g.touches.size, ignored: g.ignored.size, mouse: !!g.mouse }; });

async function s8(b) {
  console.log(`-- 8 input robustness: lost ups, lost capture, tool switch mid-drag, dismiss tap (${b.tag})`);
  const { browser, page, errors } = await open(b);
  await newEditor(page, 'robust');
  const v0 = await viewOf(page);
  // a palm id whose up is lost during a pen stroke must pan normally when it comes back
  await fire(page, { type: 'pointerdown', pointerType: 'pen', id: 7, px: 4, py: 4 });
  await fire(page, { type: 'pointerdown', pointerType: 'touch', id: 41, cx: 100, cy: 100 });
  await fire(page, { type: 'pointerup', pointerType: 'pen', id: 7, px: 4, py: 4 });
  await touch(page, [{ id: 41, path: [[0, 0], [40, 30], [80, 60]] }]);
  const v1 = await viewOf(page);
  check('lost touch up: the same id later pans the view', v1.panX !== v0.panX || v1.panY !== v0.panY);
  // a finger whose pointerup never came, released by lostpointercapture, must not become a ghost finger
  await pen(page, [[2, 2], [9, 2]]);
  await fire(page, { type: 'pointerdown', pointerType: 'touch', id: 42, cx: 0, cy: 100 });
  await cap(page, 'lostpointercapture', 'touch', 42);
  check('lostpointercapture releases a tracked finger', (await gmOf(page)).touches === 0);
  await twoFingerTap(page);
  check('with no ghost finger a two-finger tap undoes (not redoes)', !(await painted(page)).includes('2,2') && (await painted(page)).length <= 1, JSON.stringify(await painted(page)));
  // lost pen up: the next pen works
  await fire(page, { type: 'pointerdown', pointerType: 'pen', id: 7, px: 3, py: 20 });
  await pen(page, [[4, 25], [12, 25]], 8);
  check('pen-down after a lost pen-up: the new stroke draws', same((await painted(page)).filter((p) => +p.split(',')[1] >= 20), line(4, 12, 25)), JSON.stringify(await painted(page)));
  // lostpointercapture on a locked layer (no stroke object) still frees the pen
  await page.evaluate(() => { window.__ps.doc.layers[0].locked = true; });
  await fire(page, { type: 'pointerdown', pointerType: 'pen', id: 9, px: 5, py: 5 });
  check('locked layer: machine tracks the pen', (await gmOf(page)).pen === 9);
  await cap(page, 'lostpointercapture', 'pen', 9);
  check('locked layer: lostpointercapture frees the pen', (await gmOf(page)).pen === null);
  await page.evaluate(() => { window.__ps.doc.layers[0].locked = false; });
  // tab comes back: the gesture machine is reset
  await fire(page, { type: 'pointerdown', pointerType: 'pen', id: 10, px: 7, py: 7 });
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  check('visibilitychange -> visible resets the gesture machine', (await gmOf(page)).pen === null);
  check('no console errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}

async function s9(b) {
  console.log(`-- 9 tool switch / commit in the middle of a selection drag (${b.tag})`);
  const { browser, page, errors } = await open(b);
  await newEditor(page, 'drag');
  await page.evaluate(() => { window.__ps.state.filled = true; });
  await page.keyboard.press('r');
  await pen(page, [[4, 4], [7, 7]]); // a filled square
  await page.keyboard.press('m');
  await pen(page, [[3, 3], [8, 8]]); // select it
  await fire(page, { type: 'pointerdown', pointerType: 'pen', id: 7, px: 5, py: 5 });
  await fire(page, { type: 'pointermove', pointerType: 'pen', id: 7, px: 12, py: 12 });
  await page.keyboard.press('b'); // tool switch while the pen is still down
  check('tool switched to pen', (await page.evaluate(() => window.__ps.tool)) === 'pen');
  await fire(page, { type: 'pointermove', pointerType: 'pen', id: 7, px: 14, py: 14 });
  await fire(page, { type: 'pointerup', pointerType: 'pen', id: 7, px: 14, py: 14 });
  check('no TypeError after the mid-drag switch', errors.length === 0, errors.join(' | '));
  const before = (await painted(page)).length;
  await pen(page, [[20, 20], [26, 20]]);
  check('drawing still works afterwards', (await painted(page)).length === before + 7);
  check('no console errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}

async function s10(b) {
  console.log(`-- 10 the tap that closes a menu does not draw; keys are dead under a modal; palm tap after pen (${b.tag})`);
  const { browser, page, errors } = await open(b);
  await newEditor(page, 'dismiss');
  await page.locator('#btn-menu').click();
  await page.locator('.menu-pop').waitFor();
  await pen(page, [[4, 4], [10, 4]]);
  check('menu closed by the outside tap', (await page.locator('.menu-pop').count()) === 0);
  check('that tap drew nothing', (await painted(page)).length === 0);
  await pen(page, [[4, 4], [10, 4]]);
  check('the next stroke draws', same(await painted(page), line(4, 10, 4)));
  // a two-finger tap right after the pen is a palm: no undo
  await pen(page, [[4, 9], [10, 9]]);
  await touch(page, [{ id: 21, path: [[-30, 0]] }, { id: 22, path: [[30, 0]] }]);
  check('two-finger tap within 300 ms of the pen does not undo', (await painted(page)).length === 14);
  // modal open: Ctrl+Z and tool keys do nothing
  await page.locator('#btn-menu').click();
  await page.locator('#menu-export').click();
  await page.locator('.modal').waitFor();
  await page.keyboard.press('Control+z');
  await page.keyboard.press('e');
  check('Ctrl+Z does nothing under a modal', (await painted(page)).length === 14);
  check('tool key does nothing under a modal', (await page.evaluate(() => window.__ps.tool)) === 'pen');
  await page.keyboard.press('Escape');
  await page.keyboard.press('e');
  check('keys work again after the modal closes', (await page.evaluate(() => window.__ps.tool)) === 'eraser');
  check('no console errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}

async function s11(b) {
  console.log(`-- 11 layer opacity is view-only: export and picker ignore it (${b.tag})`);
  const { browser, page, errors } = await open(b);
  await newEditor(page, 'opac');
  await pen(page, [[5, 5], [5, 5]]);
  await page.evaluate(() => { window.__ps.doc.layers[0].opacity = 0.4; window.__ps.view.markDirty(); });
  const alpha = await page.evaluate(async () => {
    const { renderPngBlob } = await import('/js/ui/files.js');
    const bmp = await createImageBitmap(await renderPngBlob(window.__ps.doc, 1));
    const cv = document.createElement('canvas'); cv.width = bmp.width; cv.height = bmp.height;
    const c = cv.getContext('2d');
    c.drawImage(bmp, 0, 0);
    return c.getImageData(5, 5, 1, 1).data[3];
  });
  check('export keeps alpha 255 under a 40% layer', alpha === 255, `alpha=${alpha}`);
  await page.waitForTimeout(100);
  const shown = await page.evaluate(() => {
    const cv = document.getElementById('canvas'), v = window.__ps.view.view, d = window.devicePixelRatio || 1;
    const x = Math.round((v.panX + 5.5 * v.zoom) * d), y = Math.round((v.panY + 5.5 * v.zoom) * d);
    return Array.from(cv.getContext('2d').getImageData(x, y, 1, 1).data);
  });
  check('the canvas on screen still shows the layer faded (not pure black)', shown[0] > 40, JSON.stringify(shown));
  await page.evaluate(() => window.__ps.setColor(0xff0000ff));
  await page.keyboard.press('i');
  await pen(page, [[5, 5], [5, 5]]);
  check('picker returns alpha 255', (await page.evaluate(() => window.__ps.state.color >>> 24)) === 255);
  // pan stays a float while dragging
  await page.evaluate(() => window.__ps.view.fit());
  const p0 = (await viewOf(page)).panX;
  await page.evaluate(() => { for (let i = 0; i < 3; i++) window.__ps.view.panBy(0.4, 0); });
  check('panBy keeps fractions (3 x 0.4 = 1.2)', Math.abs((await viewOf(page)).panX - (p0 + 1.2)) < 1e-6);
  check('no console errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}

async function s12(b) {
  console.log(`-- 12 palette skin ramps, restore picker has no accept, sound re-arms (${b.tag})`);
  const fakeAudio = () => {
    window.__audio = { resumes: 0, ctx: null };
    window.AudioContext = window.webkitAudioContext = class {
      constructor() { this.state = 'suspended'; this.currentTime = 0; this.sampleRate = 44100; this.destination = {}; window.__audio.ctx = this; }
      createGain() { return { gain: { value: 1, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect(n) { return n; } }; }
      resume() { window.__audio.resumes++; this.state = 'running'; return Promise.resolve(); }
    };
  };
  const { browser, page, errors } = await open(b, { init: fakeAudio });
  await newEditor(page, 'pal');
  const pal = await (await fetch(`${base}/data/palette-zombie.json`)).json();
  const strip = await page.evaluate(() => ({
    label: document.querySelector('.strip-label')?.textContent,
    hexes: [...document.querySelectorAll('.strip .sw')].map((s) => s.dataset.hex),
  }));
  const wantSkin = pal.skin.flat();
  check('palette strip has the skin label ผิว', strip.label === 'ผิว');
  check('palette strip contains every skin colour', wantSkin.every((h) => strip.hexes.includes(h)), `${wantSkin.length} skin colours`);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), page.evaluate(() => { window.__ps.doRestore(); })]);
  check('restore file input has no accept filter (iOS greys out .pxsb)', await page.evaluate(() => !document.getElementById('file-restore').hasAttribute('accept')));
  await chooser.setFiles([]);
  await page.waitForTimeout(200);
  // sound: the context goes to 'interrupted' (iOS) and the next touch wakes it again
  await page.mouse.click(300, 300);
  const r1 = await page.evaluate(() => window.__audio.resumes);
  check('first gesture creates and resumes the audio context', r1 >= 1 && (await page.evaluate(() => window.__audio.ctx.state)) === 'running');
  await page.evaluate(() => { window.__audio.ctx.state = 'interrupted'; });
  await page.mouse.click(300, 300);
  check('a later gesture resumes it again after an interruption', (await page.evaluate(() => window.__audio.resumes)) > r1);
  check('no console errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}

// selection bar + screenshots
async function s13(b) {
  console.log(`-- 13 selection bar: flip / rotate / delete / done, layout, screenshots (${b.tag})`);
  const portraitOpts = b.tag === 'webkit' ? { ...devices['iPad Pro 11'] } : null;
  for (const portrait of portraitOpts ? [false, true] : [false]) {
    const { browser, page, errors } = await open(b, portrait ? { opts: portraitOpts } : {});
    const name = portrait ? 'portrait' : 'landscape';
    await newEditor(page, 'sel');
    await page.evaluate(() => { window.__ps.setColor(0xff0000ff); });
    await pen(page, [[4, 4], [6, 4]]); // red 3x1
    await page.evaluate(() => { window.__ps.setColor(0xffff0000); });
    await pen(page, [[4, 5], [4, 5]]);
    const view0 = await viewOf(page);
    check(`${name}: no selection bar before selecting`, !(await page.locator('#selbar').isVisible()));
    await page.keyboard.press('m');
    await pen(page, [[3, 3], [8, 6]]);
    check(`${name}: selection bar appears with a selection`, await page.locator('#selbar').isVisible());
    const labels = await page.locator('#selbar .sbtn-lbl').allTextContents();
    check(`${name}: bar labels are the Thai strings`, labels.join('|') === 'พลิกซ้ายขวา|พลิกบนล่าง|หมุน 90°|ลบ|เสร็จ', labels.join('|'));
    const view1 = await viewOf(page);
    check(`${name}: showing the bar does not move or zoom the canvas`, JSON.stringify(view0) === JSON.stringify(view1), `${JSON.stringify(view0)} vs ${JSON.stringify(view1)}`);
    const geo = await page.evaluate(() => {
      const ws = document.getElementById('workspace').getBoundingClientRect(), v = window.__ps.view.view, d = window.__ps.doc;
      const bar = document.getElementById('selbar').getBoundingClientRect();
      return { canvasBottom: ws.top + v.panY + d.h * v.zoom, barTop: bar.top, barH: bar.height, btns: [...document.querySelectorAll('#selbar .sbtn')].map((x) => { const r = x.getBoundingClientRect(); return [r.width, r.height]; }) };
    });
    check(`${name}: the bar does not cover the canvas`, geo.canvasBottom <= geo.barTop + 0.5, JSON.stringify(geo));
    check(`${name}: bar is 60 px high and every button is >= 44 px`, Math.round(geo.barH) === 60 && geo.btns.every(([w, h]) => w >= 44 && h >= 44), JSON.stringify(geo.btns));
    await page.waitForTimeout(300); // let the marching-ants frame paint
    await shot(page, b.tag, `selection-bar-${name}`);
    // flip: 3 red pixels at x=4..6 and a blue one at (4,5): after the flip over the selection (3..8) x mirrors
    const px = async () => (await painted(page)).sort().join(' ');
    const base = await px();
    const hist0 = await page.evaluate(() => window.__ps.history.undoStack.length);
    await page.locator('#selbar .sbtn.flip-h').click();
    const flipped = await px();
    check(`${name}: flip left-right mirrored the pixels`, flipped !== base && flipped.split(' ').length === base.split(' ').length && flipped.includes('7,4') && flipped.includes('7,5') && !flipped.includes('4,4'), flipped);
    check(`${name}: the flip is one undo step`, (await page.evaluate(() => window.__ps.history.undoStack.length)) === hist0 + 1);
    await page.locator('#btn-undo').click();
    check(`${name}: undo restores the pixels`, (await px()) === base);
    await page.locator('#selbar .sbtn.flip-v').click();
    check(`${name}: flip up-down moved the pixels vertically`, (await px()).includes('6,5') && !(await px()).includes('6,4'));
    await page.locator('#btn-undo').click();
    await page.locator('#selbar .sbtn.rotate').click();
    const sel = await page.evaluate(() => window.__ps.view.selection);
    check(`${name}: rotate 90 turns the selection 6x4 into 4x6`, sel && sel.w === 4 && sel.h === 6, JSON.stringify(sel));
    await page.locator('#btn-undo').click();
    check(`${name}: undo after rotate restores the pixels`, (await px()) === base);
    await page.locator('#selbar .sbtn.del').click();
    check(`${name}: delete clears the selected pixels`, (await painted(page)).length === 0);
    check(`${name}: delete hides the bar`, !(await page.locator('#selbar').isVisible()));
    await page.locator('#btn-undo').click();
    check(`${name}: undo restores the deleted pixels`, (await px()) === base);
    await pen(page, [[3, 3], [8, 6]]);
    await page.locator('#selbar .sbtn.done').click();
    check(`${name}: เสร็จ closes the bar`, !(await page.locator('#selbar').isVisible()));
    check(`${name}: back to the canvas size it had`, JSON.stringify(await viewOf(page)) === JSON.stringify(view0));
    // layers drawer open + bar: nothing overlaps
    await pen(page, [[3, 3], [8, 6]]);
    await page.locator('#btn-layers').click();
    await page.waitForTimeout(300);
    const overlap = await page.evaluate(() => {
      const dr = document.getElementById('drawer').getBoundingClientRect(), bar = document.getElementById('selbar').getBoundingClientRect();
      return dr.bottom <= bar.top + 0.5 || dr.left >= bar.right - 0.5 || dr.right <= bar.left + 0.5;
    });
    check(`${name}: the layers drawer does not sit on top of the bar`, overlap);
    await shot(page, b.tag, `selection-bar-layers-${name}`);
    check(`${name}: no console errors`, errors.length === 0, errors.join(' | '));
    await browser.close();
  }
}

// ---------- release 2a: character storage ----------
// Non-empty pixel indexes of one cel of one layer, read straight from the model.
const celPixels = (page, key, layer = 0) => page.evaluate(([key, layer]) => {
  const c = window.__ps.doc.layers[layer].cels.get(key);
  const out = [];
  if (c) for (let i = 0; i < c.data.length; i++) if (c.data[i] !== 0) out.push(i);
  return out;
}, [key, layer]);

// A release-1 database (version 1, one 'projects' store, one pxs v1 record) written before the app loads.
const SEED_DOC = (() => {
  const d = createDoc({ w: 16, h: 16, name: 'เก่า r1' });
  for (const [x, y] of [[1, 1], [2, 1], [3, 1], [3, 2], [3, 3], [8, 12]]) d.layers[0].img.set(x, y, 0xff0000ff);
  return d;
})();
const SEED_PIXELS = ['1,1', '2,1', '3,1', '3,2', '3,3', '8,12'];
const seedRecord = { id: SEED_DOC.id, name: SEED_DOC.name, updatedAt: 1000, thumb: undefined, pxs: serializeDoc(SEED_DOC) };
const seedV1 = `(${(rec) => {
  const r = indexedDB.open('pixel-studio', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('projects', { keyPath: 'id' }).put(rec); };
  r.onsuccess = () => r.result.close();
  r.onerror = (e) => e.preventDefault();
}})(${JSON.stringify(seedRecord)})`;

async function charStore(b) {
  console.log(`-- charStore character storage: round trip, incremental save, v1 -> v2 upgrade (${b.tag})`);
  {
    const { browser, page, errors } = await open(b);
    await page.evaluate(() => window.__ps.newProject({ kind: 'character', name: 'hero' }));
    await page.waitForFunction(() => document.body.dataset.screen === 'editor');
    check('character doc is 32x32 and body.dataset.kind is character', (await page.evaluate(() => `${window.__ps.doc.w}x${window.__ps.doc.h}/${document.body.dataset.kind}`)) === '32x32/character');
    await pen(page, [[4, 6], [12, 6]]);
    await page.evaluate(() => window.__ps.gotoFrame('walk/right/2'));
    await pen(page, [[4, 10], [12, 10]]);
    const a = await celPixels(page, 'idle/down/0');
    const c = await celPixels(page, 'walk/right/2');
    check('each frame holds its own stroke', a.length === 9 && c.length === 9 && !same(a, c));
    await settle(page);
    await page.reload();
    await page.waitForFunction(() => window.__ps && document.body.dataset.screen === 'home');
    await page.waitForFunction(() => document.querySelectorAll('.card').length === 1);
    await page.locator('.card-open').click();
    await page.waitForFunction(() => document.body.dataset.screen === 'editor');
    check('reopened character: both frames have the same pixels', same(await celPixels(page, 'idle/down/0'), a) && same(await celPixels(page, 'walk/right/2'), c));
    check('reopened character is on walk/right/2 and body kind is character', (await page.evaluate(() => `${window.__ps.doc.frame}/${document.body.dataset.kind}/${window.__ps.doc.kind}`)) === 'walk/right/2/character/character');
    // (b) one more stroke writes one cel only
    await pen(page, [[4, 14], [12, 14]]);
    await settle(page);
    const lw = await page.evaluate(() => window.__ps.store.lastWrite);
    check('one stroke after reopening writes 1 cel, deletes 0', lw && lw.puts === 1 && lw.deletes === 0, JSON.stringify(lw));
    // (c) 184 frames x 3 layers, then one stroke
    await page.locator('#btn-layers').click();
    await page.locator('.lbtn.add').click();
    await page.locator('.lbtn.add').click();
    check('three layers', (await page.evaluate(() => window.__ps.doc.layers.length)) === 3);
    const filled = await page.evaluate(() => {
      const { frameKeys, setCelData } = window.__ps.animLib;
      const doc = window.__ps.doc;
      const keys = frameKeys(doc.sheet.template);
      let n = 0;
      doc.layers.forEach((L, li) => {
        keys.forEach((k, ki) => {
          const d = new Uint32Array(1024).fill(0xff123456 + li);
          d[ki % 1024] = 0xff000000;
          setCelData(L, k, d);
          n++;
        });
      });
      window.__ps.autosave.schedule();
      return n;
    });
    check('filled 184 frames x 3 layers', filled === 552, String(filled));
    const t1 = await page.evaluate(async () => { const t = performance.now(); await window.__ps.autosave.flush(); return performance.now() - t; });
    const lw1 = await page.evaluate(() => window.__ps.store.lastWrite);
    check('full save wrote 552 cels', lw1.puts === 552, JSON.stringify(lw1));
    check('the store holds 552 cel records', (await page.evaluate(() => window.__ps.store.countCels(window.__ps.doc.id))) === 552);
    await pen(page, [[4, 20], [12, 20]]);
    const t2 = await page.evaluate(async () => { const t = performance.now(); await window.__ps.autosave.flush({ commit: true }); return performance.now() - t; });
    const lw2 = await page.evaluate(() => window.__ps.store.lastWrite);
    console.log(`  ${b.tag}: full flush ${t1.toFixed(0)} ms, one-stroke flush ${t2.toFixed(0)} ms`);
    check('one stroke after the big save writes 1 cel', lw2.puts === 1 && lw2.deletes === 0, JSON.stringify(lw2));
    check('that flush takes under 250 ms', t2 < 250, `${t2.toFixed(0)} ms`);
    check('no console errors', errors.length === 0, errors.join(' | '));
    await browser.close();
  }
  // (d) a release-1 database is upgraded in place
  {
    const { browser, page, errors } = await open(b, { init: seedV1 });
    await page.waitForFunction(() => window.__ps && document.body.dataset.screen === 'home');
    await page.waitForFunction(() => document.querySelectorAll('.card').length === 1);
    check('the release-1 project is listed', (await page.locator('.card .card-name').allTextContents()).join() === SEED_DOC.name);
    await page.locator('.card-open').click();
    await page.waitForFunction(() => document.body.dataset.screen === 'editor');
    check('the release-1 project opens with the same pixels', same(await painted(page), SEED_PIXELS), JSON.stringify(await painted(page)));
    check('body kind is image', (await page.evaluate(() => document.body.dataset.kind)) === 'image');
    const rec = await page.evaluate(() => new Promise((resolve) => {
      const r = indexedDB.open('pixel-studio');
      r.onsuccess = () => {
        const db = r.result;
        const g = db.transaction('projects').objectStore('projects').getAll();
        g.onsuccess = () => { db.close(); resolve({ version: db.version, stores: [...db.objectStoreNames], recs: g.result.map((x) => ({ pxs: typeof x.pxs, kind: x.kind })) }); };
      };
    }));
    check('database is now version 2 with a cels store', rec.version === 2 && rec.stores.includes('cels') && rec.stores.includes('projects'), JSON.stringify(rec));
    check('the record still has pxs and no kind', rec.recs.length === 1 && rec.recs[0].pxs === 'string' && rec.recs[0].kind === undefined, JSON.stringify(rec.recs));
    check('no console errors', errors.length === 0, errors.join(' | '));
    await browser.close();
  }
  // (e) an older tab keeps version 1 open and closes it on versionchange, as release 1 does
  {
    const browser = await b.launcher.launch({ headless: true });
    const ctx = await browser.newContext({ ...b.opts });
    await ctx.addInitScript(() => { try { localStorage.setItem('ps.onboarded', '1'); } catch { /* ignore */ } });
    const old = await ctx.newPage();
    await old.goto(`${base}/data/palette-zombie.json`);
    await old.evaluate((rec) => new Promise((resolve) => {
      const r = indexedDB.open('pixel-studio', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('projects', { keyPath: 'id' }).put(rec); };
      r.onsuccess = () => {
        window.__v1closed = false;
        r.result.onversionchange = () => { r.result.close(); window.__v1closed = true; };
        resolve();
      };
    }), seedRecord);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    await page.goto(`${base}/?test=1`);
    await page.waitForFunction(() => window.__ps && document.body.dataset.screen === 'home', null, { timeout: 15000 });
    await page.waitForFunction(() => document.querySelectorAll('.card').length === 1);
    check('the older tab was asked to close its connection', await old.evaluate(() => window.__v1closed));
    check('the app upgraded and lists the release-1 project (storage is available)', (await page.evaluate(() => !!window.__ps.store)) && (await page.locator('.card .card-name').allTextContents()).join() === SEED_DOC.name);
    await page.locator('.card-open').click();
    await page.waitForFunction(() => document.body.dataset.screen === 'editor');
    check('and opens it with the same pixels', same(await painted(page), SEED_PIXELS));
    check('no page errors', errors.length === 0, errors.join(' | '));
    await browser.close();
  }
}

async function charStrip(b) {
  console.log(`-- charStrip frame strip, frame buttons, onion skin (${b.tag})`);
  const { browser, page, errors } = await open(b);
  await page.evaluate(() => window.__ps.newProject({ kind: 'character', name: 'strip' }));
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
  const frame = () => page.evaluate(() => window.__ps.doc.frame);
  const undoN = () => page.evaluate(() => window.__ps.history.undoStack.length);
  const thumb = (k) => page.locator(`#framestrip [data-frame="${k}"]`);
  check('strip is visible for a character', await page.locator('#framestrip').isVisible());
  check('strip shows five pose buttons with counts', (await page.locator('#framestrip [data-pose]').count()) === 5);
  check('and four thumbnails for idle/down', (await page.locator('#framestrip [data-frame]').count()) === 4);

  // draw across frames
  await pen(page, [[4, 6], [12, 6]]);
  const f0 = await celPixels(page, 'idle/down/0');
  await thumb('idle/down/1').click();
  check('thumbnail 1 opens idle/down/1', (await frame()) === 'idle/down/1');
  await pen(page, [[4, 10], [12, 10]]);
  const f1 = await celPixels(page, 'idle/down/1');
  check('each frame holds its own stroke', f0.length === 9 && f1.length === 9 && !same(f0, f1));

  // onion skin on frame 1 shows frame 0
  const onion = await page.evaluate(() => {
    const v = window.__ps.view, d = window.__ps.doc;
    if (!v.onion) return null;
    const ref = window.__ps.animLib.frameImage(d, 'idle/down/0', { useOpacity: true });
    return { same: v.onion.data.length === ref.data.length && v.onion.data.every((c, i) => c === ref.data[i]), alpha: v.onionAlpha };
  });
  check('view.onion equals frame 0 on frame 1', !!onion && onion.same && onion.alpha === 0.3, JSON.stringify(onion));
  const sample = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const cv = document.getElementById('canvas'), v = window.__ps.view.view, dpr = devicePixelRatio;
    const g = cv.getContext('2d');
    const x = Math.round((v.panX + 8.5 * v.zoom) * dpr), y = Math.round((v.panY + 6.5 * v.zoom) * dpr);
    resolve(Array.from(g.getImageData(x, y, 1, 1).data).join(','));
  }))));
  const withOnion = await sample();
  await page.locator('#framestrip .onion-sw').click();
  check('onion switch off -> view.onion is null', (await page.evaluate(() => window.__ps.view.onion)) === null);
  const without = await sample();
  check('a pixel only frame 0 colours differs between onion on and off', withOnion !== without, `${withOnion} vs ${without}`);
  await page.locator('#framestrip .onion-sw').click();
  check('onion switch on again restores it', (await page.evaluate(() => !!window.__ps.view.onion)));

  // copy previous frame and undo
  await thumb('idle/down/2').click();
  check('frame 2 starts empty', (await celPixels(page, 'idle/down/2')).length === 0);
  const n0 = await undoN();
  await page.locator('#framestrip [data-op="copy"]').click();
  check('copy previous: frame 2 equals frame 1', same(await celPixels(page, 'idle/down/2'), f1));
  check('copy previous is one undo step', (await undoN()) === n0 + 1);
  await twoFingerTap(page);
  check('two-finger tap makes frame 2 empty again', (await celPixels(page, 'idle/down/2')).length === 0);
  await thumb('idle/down/0').click();
  check('copy previous is disabled on the first frame', await page.locator('#framestrip [data-op="copy"]').isDisabled());
  check('swap left is disabled on the first frame', await page.locator('#framestrip [data-op="swapL"]').isDisabled());

  // pose buttons
  await page.locator('#framestrip [data-pose="walk"]').click();
  check('เดิน goes to walk/down/0', (await frame()) === 'walk/down/0');
  await page.locator('#framestrip [data-pose="idle"]').click();
  check('ยืน goes back to idle/down/0', (await frame()) === 'idle/down/0');

  // swap, clear: one undo step each
  await thumb('idle/down/1').click();
  const n1 = await undoN();
  await page.locator('#framestrip [data-op="swapR"]').click();
  check('swap right moves the open frame to 2 and its pixels with it', (await frame()) === 'idle/down/2' && same(await celPixels(page, 'idle/down/2'), f1) && (await celPixels(page, 'idle/down/1')).length === 0);
  check('swap is one undo step', (await undoN()) === n1 + 1);
  await page.locator('#framestrip [data-op="swapL"]').click();
  check('swap left brings it back to 1', (await frame()) === 'idle/down/1' && same(await celPixels(page, 'idle/down/1'), f1));
  await page.locator('#framestrip [data-op="clear"]').click();
  check('clear empties the open frame in one step', (await celPixels(page, 'idle/down/1')).length === 0 && (await undoN()) === n1 + 3);
  check('clear is disabled on an empty frame', await page.locator('#framestrip [data-op="clear"]').isDisabled());
  await twoFingerTap(page);
  check('undo restores the cleared frame', same(await celPixels(page, 'idle/down/1'), f1));

  // align feet from the popover
  const n2 = await undoN();
  await page.locator('#framestrip .feet-btn').click();
  check('the feet popover opens', (await page.locator('.feet-pop').count()) === 1);
  await page.locator('.feet-pop [data-feet="frame"]').click();
  const rows = await celPixels(page, 'idle/down/1');
  check('align feet (this frame) lands the feet on row 29 in one undo step', Math.max(...rows.map((i) => Math.floor(i / 32))) === 29 && (await undoN()) === n2 + 1, rows.slice(-2).join());
  check('the popover closes after choosing', (await page.locator('.feet-pop').count()) === 0);
  await thumb('idle/down/0').click();
  const n3 = await undoN();
  await page.locator('#framestrip .feet-btn').click();
  await page.locator('.feet-pop [data-feet="pose"]').click();
  const r0 = await celPixels(page, 'idle/down/0');
  check('align feet (whole pose) is one undo step and moves frame 0 too', Math.max(...r0.map((i) => Math.floor(i / 32))) === 29 && (await undoN()) === n3 + 1);

  // Review Focus 1: a stroke in progress does not follow the user to the next frame
  const a0 = await celPixels(page, 'idle/down/0');
  const a1 = await celPixels(page, 'idle/down/1');
  const n4 = await undoN();
  await fire(page, { type: 'pointerdown', pointerType: 'pen', id: 7, px: 5, py: 15 });
  await fire(page, { type: 'pointermove', pointerType: 'pen', id: 7, px: 10, py: 15 });
  await page.evaluate(() => window.__ps.gotoFrame('idle/down/1'));
  await fire(page, { type: 'pointerup', pointerType: 'pen', id: 7, px: 10, py: 15 });
  check('gotoFrame mid-stroke: frame 1 got no pixels', same(await celPixels(page, 'idle/down/1'), a1));
  check('frame 0 has no partial stroke', same(await celPixels(page, 'idle/down/0'), a0));
  check('and no history entry was added', (await undoN()) === n4);

  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}

async function charDirs(b) {
  console.log(`-- charDirs direction pad, linked banner, direction mode (${b.tag})`);
  const { browser, page, errors } = await open(b);
  await page.evaluate(() => window.__ps.newProject({ kind: 'character', name: 'dirs' }));
  await page.waitForFunction(() => document.body.dataset.screen === 'editor' && document.body.dataset.kind === 'character');
  const frame = () => page.evaluate(() => window.__ps.doc.frame);
  const undoN = () => page.evaluate(() => window.__ps.history.undoStack.length);
  const dirBtn = (d) => page.locator(`#anim-overlay .dirpad [data-dir="${d}"]`);
  const banner = page.locator('#anim-overlay .link-banner');
  check('the pad has 8 direction buttons', (await page.locator('#anim-overlay .dirpad [data-dir]').count()) === 8);
  check('the open direction (down) is highlighted', (await dirBtn('down').getAttribute('aria-pressed')) === 'true');
  check('mirrored directions carry a mirror mark, others do not', (await dirBtn('left').locator('.dp-mark').count()) === 1 && (await dirBtn('right').locator('.dp-mark').count()) === 0);
  check('no linked banner on a drawn direction', !(await banner.isVisible()));

  await page.locator('#framestrip [data-pose="walk"]').click();
  await page.locator('#framestrip [data-frame="walk/down/1"]').click();
  await dirBtn('right').click();
  check('tap right: same pose and index in the right direction', (await frame()) === 'walk/right/1');
  check('the right button is now highlighted', (await dirBtn('right').getAttribute('aria-pressed')) === 'true' && (await dirBtn('down').getAttribute('aria-pressed')) === 'false');
  await pen(page, [[4, 10], [12, 10]]);
  const right = await celPixels(page, 'walk/right/1');
  check('drew 9 pixels on walk/right/1', right.length === 9);

  // a linked direction is read-only
  await dirBtn('left').click();
  check('tap left: walk/left/1', (await frame()) === 'walk/left/1');
  check('the linked banner is visible with the Thai text', await banner.isVisible() && (await banner.innerText()).includes('ทิศซ้ายกลับด้านจากทิศขวาให้อัตโนมัติ'), await banner.innerText());
  const sample = (x, y) => page.evaluate(([x, y]) => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const cv = document.getElementById('canvas'), v = window.__ps.view.view, dpr = devicePixelRatio;
    const g = cv.getContext('2d');
    resolve(Array.from(g.getImageData(Math.round((v.panX + (x + 0.5) * v.zoom) * dpr), Math.round((v.panY + (y + 0.5) * v.zoom) * dpr), 1, 1).data).join(','));
  }))), [x, y]);
  const mirrored = await sample(31 - 8, 10), blank = await sample(31 - 8, 20);
  check('the canvas shows the mirrored pixels', mirrored !== blank, `${mirrored} vs ${blank}`);
  const n0 = await undoN();
  await pen(page, [[4, 20], [12, 20]]);
  check('a pen stroke on the linked frame changes nothing', (await celPixels(page, 'walk/left/1')).length === 0 && (await undoN()) === n0);
  check('and shows the linked toast', (await page.locator('#toasts .toast').filter({ hasText: 'วาดทิศนี้เอง' }).count()) >= 1);

  // unlink
  await page.locator('#anim-overlay .link-banner [data-act="unlink"]').click();
  check('banner is gone after วาดทิศนี้เอง', !(await banner.isVisible()));
  const flip = right.map((i) => Math.floor(i / 32) * 32 + 31 - (i % 32));
  check('the own left cels equal the flipped right cels', same(await celPixels(page, 'walk/left/1'), flip));
  check('unlinking is one undo step', (await undoN()) === n0 + 1);
  check('the left button lost its mirror mark', (await dirBtn('left').locator('.dp-mark').count()) === 0);
  await twoFingerTap(page);
  check('undo makes the direction linked again', (await celPixels(page, 'walk/left/1')).length === 0 && await banner.isVisible());

  // direction mode from the menu
  await page.locator('#btn-menu').click();
  await page.locator('.menu-pop').waitFor();
  check('the menu has the direction row for a character', (await page.locator('.menu-pop [data-dirmode]').count()) === 2);
  const n1 = await undoN();
  await page.locator('.menu-pop [data-dirmode="all8"]').click();
  check('วาดเองครบ 8 ทิศ: mirror marks disappear and the banner is gone', (await page.locator('#anim-overlay .dp-mark').count()) === 0 && !(await banner.isVisible()));
  check('a toast says what changed', (await page.locator('#toasts .toast').filter({ hasText: 'ครบ 8 ทิศ' }).count()) >= 1);
  check('direction mode is one undo step', (await undoN()) === n1 + 1);
  await pen(page, [[4, 20], [12, 20]]);
  check('the left frame can be drawn on now', (await celPixels(page, 'walk/left/1')).length > 9);
  await twoFingerTap(page);
  await twoFingerTap(page);
  check('undo twice returns to mirror mode', (await page.evaluate(() => window.__ps.doc.sheet.dirMode)) === 'mirror' && await banner.isVisible());

  // image docs have no pad, no direction row
  await page.evaluate(() => window.__ps.goHome());
  await page.waitForFunction(() => document.body.dataset.screen === 'home');
  await page.evaluate(() => window.__ps.newProject({ w: 32, h: 32, name: 'img' }));
  check('an image doc shows no pad', !(await page.locator('#anim-overlay .dirpad').isVisible()));
  await page.locator('#btn-menu').click();
  await page.locator('.menu-pop').waitFor();
  check('and no direction row in the menu', (await page.locator('.menu-pop [data-dirmode]').count()) === 0);
  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}


// Task 8: loop preview. Playback at the pose's fps, scale button, drawn pixels, drag + reload, collapse.
async function charPreview(b) {
  console.log(`-- charPreview loop preview (${b.tag})`);
  const { browser, page, errors } = await open(b);
  await page.evaluate(() => window.__ps.newProject({ kind: 'character', name: 'prev' }));
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
  const P = '#anim-overlay .anim-preview';
  const scaleBtn = page.locator(`${P} [data-act="scale"]`);
  check('the preview panel is visible for a character', await page.locator(P).isVisible());
  check('the preview state is exposed', await page.evaluate(() => !!window.__ps.preview && typeof window.__ps.preview.ticks === 'number'));

  // playback: idle is 5 fps, so >= 3 ticks after 900 ms
  const t0 = await page.evaluate(() => window.__ps.preview.ticks);
  await page.waitForTimeout(900);
  const t1 = await page.evaluate(() => window.__ps.preview.ticks);
  check('idle plays at about 5 fps (ticks >= 3 after 900 ms)', t1 - t0 >= 3, `${t0} -> ${t1}`);

  // scale button: 2 (default) -> 3 -> 1 -> 2, canvas CSS size = 32 x scale
  const cssSize = () => page.evaluate((P) => { const c = document.querySelector(P + ' canvas.ap-img'); return [parseFloat(getComputedStyle(c).width), parseFloat(getComputedStyle(c).height)]; }, P);
  const seen = [];
  for (let i = 0; i < 4; i++) {
    const sc = await page.evaluate(() => window.__ps.preview.scale);
    const [w, h] = await cssSize();
    seen.push([sc, w, h, (await scaleBtn.textContent()).trim()]);
    await scaleBtn.click();
  }
  check('scale cycles 2 -> 3 -> 1 -> 2 and the canvas is 32 x scale CSS px', JSON.stringify(seen.map((x) => x[0])) === '[2,3,1,2]' && seen.every(([sc, w, h]) => w === 32 * sc && h === 32 * sc), JSON.stringify(seen));
  check('the scale button shows its value', seen.every(([sc, , , t]) => t === `${sc}×`), JSON.stringify(seen));
  check('the scale is saved in the settings', (await page.evaluate(() => JSON.parse(localStorage.getItem('ps.settings')).previewScale)) === 3);

  // a drawn pixel shows in the preview canvas at the matching spot (read while frame 0 is the one on show)
  await pen(page, [[10, 12], [12, 12]]);
  await page.waitForTimeout(100);
  // index check and colour read happen in ONE evaluate, so frame 0's slot cannot end in between
  const readPx = () => page.evaluate(() => {
    const c = document.querySelector('#anim-overlay .anim-preview canvas.ap-img');
    const d = c.getContext('2d').getImageData(0, 0, 32, 32).data;
    const at = (x, y) => Array.from(d.slice((y * 32 + x) * 4, (y * 32 + x) * 4 + 4));
    const ref = window.__ps.animLib.frameImage(window.__ps.doc, 'idle/down/0').data;
    const r = ref[12 * 32 + 11];
    return { index: window.__ps.preview.index, got: at(11, 12), want: [r & 255, (r >> 8) & 255, (r >>> 16) & 255, r >>> 24], blank: at(20, 20) };
  });
  let px = await readPx();
  for (let i = 0; i < 100 && px.index !== 0; i++) { await page.waitForTimeout(20); px = await readPx(); }
  check('the drawn pixel colour appears in the preview at the same spot', px.got.join() === px.want.join() && px.got[3] === 255 && px.blank[3] === 0, JSON.stringify(px));

  // a non-looping pose plays through, holds, restarts
  await page.locator('#framestrip [data-pose="attack"]').click();
  await page.waitForFunction(() => window.__ps.preview.index === 5, null, { timeout: 3000, polling: 20 });
  const tHold = await page.evaluate(() => performance.now());
  await page.waitForFunction(() => window.__ps.preview.index === 0, null, { timeout: 3000, polling: 20 });
  const held = (await page.evaluate(() => performance.now())) - tHold;
  check('attack (no loop) holds its last frame about 500 ms, then restarts', held >= 350 && held <= 900, `${Math.round(held)} ms`);
  await page.locator('#framestrip [data-pose="idle"]').click();

  // toggles
  const box = page.locator(`${P} [data-act="box"]`), feet = page.locator(`${P} [data-act="feet"]`);
  check('กรอบตัว is off and จุดเท้า is on by default', (await box.getAttribute('aria-pressed')) === 'false' && (await feet.getAttribute('aria-pressed')) === 'true');
  await box.click();
  await feet.click();
  const st = await page.evaluate(() => JSON.parse(localStorage.getItem('ps.settings')));
  check('the toggles flip and are saved', (await box.getAttribute('aria-pressed')) === 'true' && (await feet.getAttribute('aria-pressed')) === 'false' && st.previewBox === true && st.previewFeet === false, JSON.stringify(st));
  await box.click();
  await feet.click();

  // drag by the header, survives a reload
  const rect = () => page.evaluate((P) => { const q = document.querySelector(P).getBoundingClientRect(); const o = document.getElementById('anim-overlay').getBoundingClientRect(); return { x: Math.round(q.left - o.left), y: Math.round(q.top - o.top) }; }, P);
  const r0 = await rect();
  const hb = await page.locator(`${P} .ap-head`).boundingBox();
  const hx = hb.x + 12, hy = hb.y + hb.height / 2;
  await page.mouse.move(hx, hy);
  await page.mouse.down();
  await page.mouse.move(hx + 40, hy + 30, { steps: 4 });
  await page.mouse.move(hx + 80, hy + 60, { steps: 4 });
  await page.mouse.up();
  const r1 = await rect();
  check('dragging the header moves the panel', Math.abs(r1.x - (r0.x + 80)) <= 1 && Math.abs(r1.y - (r0.y + 60)) <= 1, JSON.stringify([r0, r1]));
  const saved = await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('ps.settings')); return [s.previewX, s.previewY]; });
  check('the position is saved', Math.abs(saved[0] - r1.x) <= 1 && Math.abs(saved[1] - r1.y) <= 1, JSON.stringify([saved, r1]));
  await settle(page);
  await page.reload();
  await page.waitForFunction(() => window.__ps, null, { timeout: 10000 });
  await page.evaluate(() => window.__ps.newProject({ kind: 'character', name: 'prev2' }));
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
  const r2 = await rect();
  check('the position survives a reload', Math.abs(r2.x - r1.x) <= 1 && Math.abs(r2.y - r1.y) <= 1, JSON.stringify([r1, r2]));

  // the 96x96 picture is a drag handle too (the 28 px header alone is below the touch-target size)
  const sb = await page.locator(`${P} .ap-stage`).boundingBox();
  check('the picture is at least 44 px tall (a big enough drag target)', sb.width >= 44 && sb.height >= 44, JSON.stringify(sb));
  const sx = sb.x + sb.width / 2, sy = sb.y + sb.height / 2;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.up();
  const r3 = await rect();
  check('a tap on the picture moves nothing', r3.x === r2.x && r3.y === r2.y, JSON.stringify([r2, r3]));
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.move(sx - 20, sy + 10, { steps: 3 });
  await page.mouse.move(sx - 40, sy + 20, { steps: 3 });
  await page.mouse.up();
  const r4 = await rect();
  check('dragging the picture moves the panel', Math.abs(r4.x - (r2.x - 40)) <= 1 && Math.abs(r4.y - (r2.y + 20)) <= 1, JSON.stringify([r2, r4]));

  // collapse and expand
  await page.locator(`${P} [data-act="collapse"]`).click();
  const chip = await page.evaluate((P) => { const e = document.querySelector(P); const q = e.getBoundingClientRect(); return { w: Math.round(q.width), h: Math.round(q.height), cls: e.classList.contains('collapsed') }; }, P);
  check('ย่อ collapses it to a 44x44 chip', chip.cls && chip.w === 44 && chip.h === 44, JSON.stringify(chip));
  check('the collapsed state is saved', (await page.evaluate(() => JSON.parse(localStorage.getItem('ps.settings')).previewCollapsed)) === true);
  const tc0 = await page.evaluate(() => window.__ps.preview.ticks);
  await page.waitForTimeout(500);
  check('a collapsed preview does not keep animating', (await page.evaluate(() => window.__ps.preview.ticks)) === tc0);
  await page.locator(`${P} [data-act="expand"]`).click();
  check('the chip expands again', !(await page.locator(P).evaluate((e) => e.classList.contains('collapsed'))) && (await page.locator(`${P} [data-act="scale"]`).isVisible()));
  await page.waitForTimeout(500);
  check('and the animation runs again', (await page.evaluate(() => window.__ps.preview.ticks)) > tc0);

  // image docs have no preview
  await page.evaluate(() => window.__ps.goHome());
  await page.waitForFunction(() => document.body.dataset.screen === 'home');
  await page.evaluate(() => window.__ps.newProject({ w: 32, h: 32, name: 'img' }));
  check('an image doc shows no preview', !(await page.locator(P).isVisible()));
  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}

async function charGrid(b) {
  console.log(`-- charGrid whole-sheet grid (${b.tag})`);
  const { browser, page, errors } = await open(b);
  await page.evaluate(() => window.__ps.newProject({ kind: 'character', name: 'grid' }));
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
  const G = '#animgrid';
  const isOpen = () => page.locator(G).isVisible();
  const cls = (k) => page.evaluate(([G, k]) => document.querySelector(`${G} .cell[data-frame="${k}"]`)?.className ?? null, [G, k]);
  // a synthetic swipe on an element (pointer events of the given type, so finger, pen and mouse all count)
  const swipe = (sel, { dy, dx = 0, ms = 120, type = 'touch', fromTop = false }) => page.evaluate(async ([sel, dy, dx, ms, type, fromTop]) => {
    const e = document.querySelector(sel), r = e.getBoundingClientRect();
    const x0 = r.left + r.width / 2, y0 = fromTop ? r.top + 6 : r.top + r.height / 2;
    const ev = (t, x, y) => e.dispatchEvent(new PointerEvent(t, { pointerId: 31, pointerType: type, isPrimary: true, bubbles: true, cancelable: true, buttons: t === 'pointerup' ? 0 : 1, clientX: x, clientY: y }));
    ev('pointerdown', x0, y0);
    const n = 6;
    for (let i = 1; i <= n; i++) { await new Promise((res) => setTimeout(res, ms / n)); ev('pointermove', x0 + (dx * i) / n, y0 + (dy * i) / n); }
    ev('pointerup', x0 + dx, y0 + dy);
  }, [sel, dy, dx, ms, type, fromTop]);

  check('the ▦ button is visible with the label ทั้งตัว and a 48 px width', await page.evaluate(() => { const g = document.querySelector('#framestrip .grid-btn'); const q = g.getBoundingClientRect(); return g.offsetParent !== null && q.width >= 44 && q.height >= 44 && g.textContent.trim() === 'ทั้งตัว' && g.getAttribute('aria-label') === 'ตารางทั้งตัว'; }));
  check('the grid is closed at the start', !(await isOpen()));

  // one drawn frame, then open it from the button
  await pen(page, [[10, 12], [12, 12]]);
  await page.evaluate(() => window.__ps.gotoFrame('idle/right/0'));
  await pen(page, [[10, 12], [12, 12]]);
  await page.evaluate(() => window.__ps.gotoFrame('idle/down/0'));
  await page.locator('#framestrip .grid-btn').click();
  check('▦ opens the grid', await isOpen());
  check('a human sheet has 184 cells', (await page.locator(`${G} .cell`).count()) === 184);
  const sizes = await page.evaluate((G) => [...document.querySelectorAll(`${G} .cell`)].map((c) => { const q = c.getBoundingClientRect(); return Math.min(q.width, q.height); }), G);
  check('every cell is at least 44 px', Math.min(...sizes) >= 43.5, String(Math.min(...sizes)));
  check('the rows are 8 directions, the headers are the 5 poses', (await page.locator(`${G} .ag-row-label`).count()) === 8 && (await page.locator(`${G} .ag-pose`).allTextContents()).join('|').replace(/\s+/g, ' ') === 'ยืน 4|เดิน 4|ตี 6|เจ็บ 3|ตาย 6');
  const c0 = await cls('idle/down/0'), cm = await cls('idle/left/0'), ce = await cls('idle/down/1');
  check('a drawn frame is is-drawn and is-current', /\bis-drawn\b/.test(c0) && /\bis-current\b/.test(c0), c0);
  check('a mirrored frame is is-mirrored', /\bis-mirrored\b/.test(cm) && !/\bis-current\b/.test(cm), cm);
  check('an empty frame is is-empty', /\bis-empty\b/.test(ce), ce);
  const px = await page.evaluate((G) => {
    const c = document.querySelector(`${G} .cell[data-frame="idle/down/0"] canvas`);
    const d = c.getContext('2d').getImageData(0, 0, 32, 32).data;
    const on = (x, y) => d[(y * 32 + x) * 4 + 3] > 0;
    return { w: c.width, h: c.height, drawn: on(11, 12), blank: on(20, 20) };
  }, G);
  check('the cell shows the frame at 32 px with the drawn pixel', px.w === 32 && px.h === 32 && px.drawn && !px.blank, JSON.stringify(px));
  check('the mirrored cell shows the flipped picture', await page.evaluate((G) => {
    const d = document.querySelector(`${G} .cell[data-frame="idle/left/0"] canvas`).getContext('2d').getImageData(0, 0, 32, 32).data;
    return d[(12 * 32 + (31 - 11)) * 4 + 3] > 0 && d[(12 * 32 + 11) * 4 + 3] === 0;
  }, G));

  // refresh on 'frame' (current moves) and 'history' (a stroke) while open
  await page.evaluate(() => window.__ps.gotoFrame('idle/down/1'));
  check('the grid follows the open frame', /\bis-current\b/.test(await cls('idle/down/1')) && !/\bis-current\b/.test(await cls('idle/down/0')));
  check('moving the frame did not close the grid', await isOpen());
  await page.evaluate(() => window.__gridMark = document.querySelector('#animgrid .cell[data-frame="idle/down/1"]'));
  await pen(page, [[4, 4], [8, 4]]);
  check('a stroke while open turns the cell is-drawn', /\bis-drawn\b/.test(await cls('idle/down/1')));
  check('the cells are reused, not rebuilt', await page.evaluate(() => window.__gridMark === document.querySelector('#animgrid .cell[data-frame="idle/down/1"]')));
  await page.evaluate(() => { window.__ps.doc.sheet.drafts.push('idle/up/0'); window.__ps.gotoFrame('idle/up/0'); document.dispatchEvent(new CustomEvent('ps-action', { detail: 'history' })); });
  check('a draft frame is is-draft', /\bis-draft\b/.test(await cls('idle/up/0')), await cls('idle/up/0'));
  await page.evaluate(() => window.__ps.gotoFrame('idle/down/0'));

  // close from the X button and from Escape
  check('the X button is at least 44 px and labelled ปิด', await page.evaluate(() => { const q = document.querySelector('#animgrid .ag-close'); const r = q.getBoundingClientRect(); return r.width >= 44 && r.height >= 44 && q.getAttribute('aria-label') === 'ปิด'; }));
  await page.locator(`${G} .ag-close`).click();
  check('the X button closes the grid', !(await isOpen()));
  await page.locator('#framestrip .grid-btn').click();
  await page.keyboard.press('Escape');
  check('Escape closes the grid', !(await isOpen()));

  // a tap on a cell jumps there and closes
  await page.locator('#framestrip .grid-btn').click();
  await page.locator(`${G} .cell[data-frame="death/up_left/5"]`).click();
  check('tapping death/up_left/5 opens that frame', (await page.evaluate(() => window.__ps.doc.frame)) === 'death/up_left/5');
  check('and closes the grid', !(await isOpen()));
  check('and the strip shows ตาย with 6 frames', await page.evaluate(() => document.querySelector('#framestrip [data-pose="death"]').getAttribute('aria-pressed') === 'true' && document.querySelectorAll('#framestrip .fs-thumb').length === 6));
  await page.evaluate(() => window.__ps.gotoFrame('idle/down/0'));

  // a layers drawer opened while the sheet is open must not end up hidden under it
  await page.locator('#framestrip .grid-btn').click();
  await page.locator('#btn-layers').click();
  check('opening the layers drawer closes the grid', !(await isOpen()));
  await page.waitForTimeout(500); // the drawer slides in
  const drawerHit = await page.evaluate(() => { const d = document.getElementById('drawer'), q = d.getBoundingClientRect(); const pts = [0.2, 0.5, 0.8].map((f) => document.elementFromPoint((q.left + q.right) / 2, q.top + q.height * f)); return { open: d.classList.contains('open'), h: Math.round(q.height), ok: pts.every((p) => p && d.contains(p)) }; });
  check('and the drawer is open and hittable', drawerHit.open && drawerHit.h > 100 && drawerHit.ok, JSON.stringify(drawerHit));
  await page.locator('#btn-layers').click();

  // first-of-pose cells keep their full 44 px: 1 px inside either edge still hits the cell itself
  await page.locator('#framestrip .grid-btn').click();
  await page.waitForTimeout(400); // the sheet slides up
  const edges = await page.evaluate((G) => ['idle/down/0', 'walk/down/0', 'attack/up/0', 'hurt/left/0', 'death/right/0'].map((k) => {
    const c = document.querySelector(`${G} .cell[data-frame="${k}"]`);
    c.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const r = c.getBoundingClientRect(), y = (r.top + r.bottom) / 2;
    const l = document.elementFromPoint(r.left + 1, y), rt = document.elementFromPoint(r.right - 1, y);
    return { k, w: r.width, l: l === c || c.contains(l), r: rt === c || c.contains(rt) };
  }), G);
  check('first-of-pose cells are 44 px wide and hittable 1 px inside both edges', edges.every((x) => x.w >= 43.5 && x.l && x.r), JSON.stringify(edges));
  // a repaint costs 184 putImageData calls: moving the frame or tapping a cell must not repaint anything
  await page.evaluate(() => { window.__puts = 0; const o = CanvasRenderingContext2D.prototype.putImageData; CanvasRenderingContext2D.prototype.putImageData = function (...a) { if (this.canvas.closest('#animgrid')) window.__puts++; return o.apply(this, a); }; });
  await page.evaluate(() => window.__ps.gotoFrame('walk/down/0'));
  await page.evaluate(() => window.__ps.gotoFrame('idle/down/0'));
  check('moving the frame while open repaints no cell', (await page.evaluate(() => window.__puts)) === 0, String(await page.evaluate(() => window.__puts)));
  // a draft cue that is not the orange of the current frame, on a draft that is the current frame too
  await page.evaluate(() => { window.__ps.doc.sheet.drafts.push('idle/up/0'); window.__ps.gotoFrame('idle/up/0'); document.dispatchEvent(new CustomEvent('ps-action', { detail: 'history' })); });
  const cue = await page.evaluate((G) => {
    const c = document.querySelector(`${G} .cell[data-frame="idle/up/0"]`), a = getComputedStyle(c, '::after'), s = getComputedStyle(c);
    const other = document.querySelector(`${G} .cell[data-frame="idle/up/1"]`);
    return { cur: c.classList.contains('is-current') && c.classList.contains('is-draft'), after: a.content, border: a.borderTopColor, style: a.borderTopStyle, outline: s.outlineColor, noChecker: s.backgroundImage === 'none', otherAfter: getComputedStyle(other, '::after').content };
  }, G);
  check('a draft frame shows a dashed cue that is not the current outline colour, even when current', cue.cur && cue.after !== 'none' && cue.style === 'dashed' && cue.border !== cue.outline && cue.otherAfter === 'none' && cue.noChecker, JSON.stringify(cue));
  await page.evaluate(() => { window.__ps.gotoFrame('idle/down/0'); window.__puts = 0; });
  await page.locator(`${G} .cell[data-frame="walk/down/0"]`).click();
  check('tapping a cell closes the sheet and repaints nothing', !(await isOpen()) && (await page.evaluate(() => window.__puts)) === 0, String(await page.evaluate(() => window.__puts)));
  await page.evaluate(() => window.__ps.gotoFrame('idle/down/0'));

  // swipes
  await swipe('#framestrip', { dy: -70, dx: 6 });
  check('an upward swipe on the strip opens the grid', await isOpen());
  await swipe(`${G} .ag-head`, { dy: 70, dx: -5 });
  check('a downward swipe on the handle closes it', !(await isOpen()));
  await swipe('#framestrip', { dy: -70, type: 'pen' });
  check('a pen swipe opens it too', await isOpen());
  await page.keyboard.press('Escape');
  await swipe('#framestrip', { dy: -20 });
  check('a swipe under 40 px does nothing', !(await isOpen()));
  await swipe('#framestrip', { dy: -60, dx: 70 });
  check('a diagonal swipe does nothing', !(await isOpen()));
  await swipe('#framestrip', { dy: -70, ms: 900 });
  check('a slow swipe (over 500 ms) does nothing', !(await isOpen()));
  await swipe('#framestrip', { dy: 70 });
  check('a downward swipe on the strip does nothing', !(await isOpen()));
  // starting on a thumbnail: opens, but does not also change the frame
  const f0 = await page.evaluate(() => window.__ps.doc.frame);
  await swipe('#framestrip [data-frame="idle/down/2"]', { dy: -60 });
  check('a swipe that starts on a thumbnail opens the grid', await isOpen());
  check('and does not also jump to that thumbnail', (await page.evaluate(() => window.__ps.doc.frame)) === f0);
  await page.keyboard.press('Escape');
  await swipe('#framestrip [data-pose="walk"]', { dy: -60 });
  check('a swipe that starts on a pose tab does not change the pose', (await page.evaluate(() => window.__ps.doc.frame)) === f0);
  await page.keyboard.press('Escape');
  // the same with a trusted mouse drag: it really produces a click, so only the swallow keeps the thumbnail from being tapped
  const mouseSwipe = async (sel) => {
    const q = await page.locator(sel).boundingBox();
    const x = q.x + q.width / 2, y = q.y + q.height / 2;
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x, y - 30, { steps: 3 }); await page.mouse.move(x, y - 60, { steps: 3 }); await page.mouse.up();
  };
  await mouseSwipe('#framestrip [data-frame="idle/down/2"]');
  check('a real mouse swipe from a thumbnail opens the grid but does not tap the thumbnail', (await isOpen()) && (await page.evaluate(() => window.__ps.doc.frame)) === f0);
  await page.keyboard.press('Escape');
  await mouseSwipe('#framestrip [data-pose="walk"]');
  check('a real mouse swipe from a pose tab does not switch the pose', (await isOpen()) && (await page.evaluate(() => window.__ps.doc.frame)) === f0);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await page.locator('#framestrip [data-frame="idle/down/1"]').click();
  check('and a normal tap right after still works', (await page.evaluate(() => window.__ps.doc.frame)) === 'idle/down/1');
  await page.evaluate(() => window.__ps.gotoFrame('idle/down/0'));
  // a release that never arrives must not turn swipes off for good
  await page.evaluate(() => document.getElementById('framestrip').dispatchEvent(new PointerEvent('pointerdown', { pointerId: 40, pointerType: 'touch', isPrimary: true, bubbles: true, clientX: 300, clientY: 700, buttons: 1 })));
  await page.waitForTimeout(650);
  await swipe('#framestrip', { dy: -70 });
  check('a lost pointerup does not disable the swipe', await isOpen());
  await page.keyboard.press('Escape');
  check('the strip, its thumbnail group and a thumbnail let the browser pan sideways only', JSON.stringify(await page.evaluate(() => ['#framestrip', '#framestrip .fs-thumbs', '#framestrip .fs-thumb'].map((s) => getComputedStyle(document.querySelector(s)).touchAction))) === '["pan-x","pan-x","pan-x"]');

  // an animal sheet has 8 x (4 + 6 + 6 + 3 + 6) cells, and an image doc has none
  await page.locator('#framestrip .grid-btn').click();
  check('the grid is open before a new project replaces the doc', await isOpen());
  await page.evaluate(() => window.__ps.newProject({ kind: 'character', name: 'cat', template: 'animal' }));
  await page.waitForFunction(() => window.__ps.doc.name === 'cat' && document.body.dataset.kind === 'character');
  check('a new project closes the grid', !(await isOpen()));
  await page.locator('#framestrip .grid-btn').click();
  const animalCells = await page.locator(`${G} .cell`).count();
  const tmpl = await page.evaluate(() => window.__ps.doc.sheet.template);
  const expect = await page.evaluate(() => { const T = window.__ps.animLib.frameKeys('animal'); return T.length; });
  check('an animal sheet has one cell per frame of its template', animalCells === expect && tmpl === 'animal', `${animalCells} ${expect}`);
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__ps.goHome());
  await page.waitForFunction(() => document.body.dataset.screen === 'home');
  await page.evaluate(() => window.__ps.newProject({ w: 32, h: 32, name: 'img' }));
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
  check('an image doc has no ▦ button and no grid', !(await page.locator('#framestrip .grid-btn').isVisible()) && !(await isOpen()));
  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}

// ---------- release 2a: Home, new character, character cards (Task 10) ----------
// frame key -> sorted non-empty pixel indexes, for every layer's cels (empty frames cost nothing).
const allCels = (page) => page.evaluate(() => {
  const out = {};
  window.__ps.doc.layers.forEach((L, li) => {
    for (const [k, img] of L.cels) {
      const px = [];
      for (let i = 0; i < img.data.length; i++) if (img.data[i] !== 0) px.push(`${i}:${img.data[i]}`);
      if (px.length) out[`${li}:${k}`] = px.join(',');
    }
  });
  return out;
});
const sameCels = (a, b) => { const ka = Object.keys(a).sort(), kb = Object.keys(b).sort(); return ka.length > 0 && ka.join('|') === kb.join('|') && ka.every((k) => a[k] === b[k]); };
// true when the card's thumbnail image has at least one non-transparent pixel
const thumbHasPixels = (page, name) => page.evaluate(async (name) => {
  const card = [...document.querySelectorAll('.card')].find((c) => c.querySelector('.card-name').textContent === name);
  const img = card && card.querySelector('img.card-thumb');
  if (!img) return false;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data;
  for (let i = 3; i < d.length; i += 4) if (d[i] !== 0) return true;
  return false;
}, name);
const cardByName = (page, name) => page.locator('.card', { has: page.locator('.card-name', { hasText: name }) });
const toHome = async (page) => { await page.locator('#btn-home').click(); await page.waitForFunction(() => document.body.dataset.screen === 'home'); };
const openCard = async (page, name) => { await cardByName(page, name).locator('.card-open').click(); await page.waitForFunction(() => document.body.dataset.screen === 'editor'); };
const cardMenu = async (page, name, item) => { await cardByName(page, name).locator('.card-more').click(); await page.locator(`.card-pop .pop-item.${item}`).click(); };

async function charHome(b) {
  console.log(`-- charHome new character, cards, duplicate, rename, delete, backup/restore (${b.tag})`);
  const { browser, page, errors } = await open(b);
  // create through the real sheet
  await page.locator('#btn-new').click();
  await page.locator('.new-sheet').waitFor();
  check('ภาพ is preselected', (await page.locator('.kind-card[aria-pressed="true"]').getAttribute('data-kind')) === 'image');
  await page.locator('.kind-card[data-kind="character"]').click();
  check('the character fields show and the size fields hide', await page.locator('.char-fields').isVisible() && !(await page.locator('.preset-row').isVisible()));
  check('the default name is ตัวละคร 1', (await page.locator('.new-sheet input[type="text"]').inputValue()) === 'ตัวละคร 1');
  check('คน and กลับด้านให้ are the default choices', (await page.locator('[data-template][aria-pressed="true"]').getAttribute('data-template')) === 'human' && (await page.locator('[data-dirmode][aria-pressed="true"]').getAttribute('data-dirmode')) === 'mirror');
  await page.locator('.new-sheet input[type="text"]').fill('ซอมบี้ทดสอบ');
  await page.locator('[data-template="animal"]').click();
  await page.locator('[data-dirmode="all8"]').click();
  await page.locator('.mbtn.primary').click();
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
  check('the editor shows the strip for the new character', await page.locator('#framestrip').isVisible() && (await page.evaluate(() => `${window.__ps.doc.kind}/${window.__ps.doc.name}/${window.__ps.doc.sheet.template}/${window.__ps.doc.sheet.dirMode}`)) === 'character/ซอมบี้ทดสอบ/animal/all8');
  const id0 = await page.evaluate(() => window.__ps.doc.id);
  await settle(page);
  await toHome(page);
  check('the card has the ตัวละคร badge', (await cardByName(page, 'ซอมบี้ทดสอบ').locator('.card-badge').textContent()) === 'ตัวละคร');
  check('an empty character has an empty thumbnail', !(await thumbHasPixels(page, 'ซอมบี้ทดสอบ')));
  // draw on two frames
  await openCard(page, 'ซอมบี้ทดสอบ');
  await pen(page, [[4, 6], [12, 6]]);
  await page.evaluate(() => window.__ps.gotoFrame('walk/right/2'));
  await pen(page, [[4, 10], [12, 10]]);
  await page.evaluate(() => window.__ps.gotoFrame('idle/down/0'));
  const orig = await allCels(page);
  check('two frames are drawn', Object.keys(orig).length === 2);
  await page.evaluate(() => { window.__ps.doc.gameId = 'hero_x'; window.__ps.autosave.schedule(); });
  await settle(page);
  await toHome(page);
  check('after drawing on idle/down/0 the thumbnail is not empty', await thumbHasPixels(page, 'ซอมบี้ทดสอบ'));
  // duplicate
  await cardMenu(page, 'ซอมบี้ทดสอบ', 'dup');
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 2);
  const copyName = 'ซอมบี้ทดสอบ (สำเนา)';
  check('the copy keeps the badge', (await cardByName(page, copyName).locator('.card-badge').count()) === 1);
  await openCard(page, copyName);
  const copyId = await page.evaluate(() => window.__ps.doc.id);
  check('the copy has a new id and identical frames', copyId !== id0 && sameCels(await allCels(page), orig));
  check('a duplicate clears the game id (it must not overwrite the original in the game)', (await page.evaluate(() => window.__ps.doc.gameId)) === '');
  await toHome(page);
  // rename keeps the frames
  await cardMenu(page, copyName, 'rename');
  await page.locator('.modal input.field').fill('ซอมบี้ใหม่');
  await page.locator('.mbtn.primary').click();
  await page.waitForFunction(() => [...document.querySelectorAll('.card-name')].some((n) => n.textContent === 'ซอมบี้ใหม่'));
  await openCard(page, 'ซอมบี้ใหม่');
  check('rename keeps every frame, id and kind', sameCels(await allCels(page), orig) && (await page.evaluate(() => window.__ps.doc.kind)) === 'character');
  check('the renamed copy kept its id', (await page.evaluate(() => window.__ps.doc.id)) === copyId);
  await toHome(page);
  // delete the copy: its cels go too
  check('the copy has cel records before delete', (await page.evaluate((i) => window.__ps.store.countCels(i), copyId)) === 2);
  await cardMenu(page, 'ซอมบี้ใหม่', 'del');
  await page.locator('.mbtn.danger').click();
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 1);
  check('delete leaves no cel records of the copy', (await page.evaluate((i) => window.__ps.store.countCels(i), copyId)) === 0);
  check('the original still has its cel records', (await page.evaluate((i) => window.__ps.store.countCels(i), id0)) === 2);
  // backup with one image and one character, restored in a fresh context
  await page.evaluate(() => window.__ps.newProject({ w: 16, h: 16, name: 'รูปคู่' }));
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
  await pen(page, [[2, 2], [10, 2]]);
  const imgBefore = await painted(page);
  await settle(page);
  await toHome(page);
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 2);
  const dl = await download(page, () => page.locator('#btn-backup').click());
  const parsed = parseBackup(dl.text);
  check('the backup holds the image and the character', parsed.projects.length === 2 && parsed.projects.some((p) => p.doc.kind === 'character'));
  // restoring into the same store imports copies: new ids, and the game id is cleared
  const [chooser0] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), page.locator('#btn-restore').click()]);
  await chooser0.setFiles(dl.file);
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 4);
  const copies = await page.evaluate(async (id0) => {
    const list = await window.__ps.store.listProjects();
    const c = list.find((p) => p.kind === 'character' && p.id !== id0 && p.name.startsWith('ซอมบี้ทดสอบ') && p.name !== 'ซอมบี้ทดสอบ');
    const orig = await window.__ps.store.loadProject(id0);
    return { copyGame: c ? (await window.__ps.store.loadProject(c.id)).gameId : null, origGame: orig.gameId };
  }, id0);
  check('restore-as-copy clears the game id and the original keeps its own', copies.copyGame === '' && copies.origGame === 'hero_x', JSON.stringify(copies));
  await browser.close();
  const fresh = await open(b);
  const [chooser] = await Promise.all([fresh.page.waitForEvent('filechooser', { timeout: 8000 }), fresh.page.locator('#btn-restore').click()]);
  await chooser.setFiles(dl.file);
  await fresh.page.waitForFunction(() => document.querySelectorAll('.card').length === 2);
  check('both cards are back, the character with its badge', (await fresh.page.locator('.card-badge').count()) === 1 && (await cardByName(fresh.page, 'ซอมบี้ทดสอบ').locator('.card-badge').count()) === 1);
  await openCard(fresh.page, 'ซอมบี้ทดสอบ');
  check('the restored character has every frame', sameCels(await allCels(fresh.page), orig));
  check('the restored character keeps its template, direction mode and game id (normal restore)', (await fresh.page.evaluate(() => `${window.__ps.doc.sheet.template}/${window.__ps.doc.sheet.dirMode}/${window.__ps.doc.gameId}`)) === 'animal/all8/hero_x');
  await toHome(fresh.page);
  await openCard(fresh.page, 'รูปคู่');
  check('the restored image has its pixels', same(await painted(fresh.page), imgBefore));
  check('no console errors', errors.length === 0 && fresh.errors.length === 0, errors.concat(fresh.errors).join(' | '));
  await fresh.browser.close();
}

// R17: a stray cel record never makes a character unopenable, and delete always clears the cel range.
const rawPutCel = (page, k, shape) => page.evaluate(([k, shape]) => new Promise((resolve, reject) => {
  const r = indexedDB.open('pixel-studio');
  r.onsuccess = () => {
    const db = r.result;
    const t = db.transaction('cels', 'readwrite');
    t.objectStore('cels').put({ k, data: shape === 'plain' ? new Array(1024).fill(1) : new Uint32Array(shape || 1024).fill(0xff0000ff) });
    t.oncomplete = () => { db.close(); resolve(); };
    t.onerror = () => reject(t.error);
  };
  r.onerror = () => reject(r.error);
}), [k, shape]);

async function charStray(b) {
  console.log(`-- charStray stray cel records, delete clears the cel range (${b.tag})`);
  const { browser, page, errors } = await open(b);
  await page.evaluate(() => window.__ps.newProject({ kind: 'character', name: 'stray' }));
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
  await pen(page, [[4, 6], [12, 6]]);
  const orig = await allCels(page);
  const { id, layerId } = await page.evaluate(() => ({ id: window.__ps.doc.id, layerId: window.__ps.doc.layers[0].id }));
  await settle(page);
  await toHome(page);
  await rawPutCel(page, `${id}|no-such-layer|idle/down/0`); // layer id not in the doc
  await rawPutCel(page, `${id}|${layerId}|walk/right/99`); // frame key not valid for the template
  await rawPutCel(page, `${id}|${layerId}|bogus`); // not a frame key at all
  await rawPutCel(page, `${id}|a|b|idle/down/1`); // a layer id that is not in this doc
  await rawPutCel(page, `${id}|${layerId}|idle/down/2`, 5); // right key, wrong length
  await rawPutCel(page, `${id}|${layerId}|idle/down/3`, 'plain'); // right key, not a Uint32Array
  check('six stray records are in the store next to the real one', (await page.evaluate((i) => window.__ps.store.countCels(i), id)) === 7);
  await page.reload();
  await page.waitForFunction(() => window.__ps && document.body.dataset.screen === 'home');
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 1);
  await openCard(page, 'stray');
  check('the character opens with its drawn frame intact', sameCels(await allCels(page), orig));
  await toHome(page);
  const dl = await download(page, () => page.locator('#btn-backup').click());
  const doc = parseBackup(dl.text).projects[0].doc;
  const cel = doc.layers[0].cels.get('idle/down/0');
  check('a backup of it still contains the valid frame, equal to what was drawn', !!cel && doc.layers[0].cels.size === 1 && sameCels({ '0:idle/down/0': [...cel.data].flatMap((v, i) => (v !== 0 ? [`${i}:${v}`] : [])).join(',') }, orig), String(doc.layers[0].cels.size));
  // delete always clears the range: record is a character, record is an image, record is gone
  await cardMenu(page, 'stray', 'del');
  await page.locator('.mbtn.danger').click();
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 0);
  check('deleting the character clears every cel record, strays too', (await page.evaluate((i) => window.__ps.store.countCels(i), id)) === 0);
  await page.evaluate(() => window.__ps.newProject({ w: 16, h: 16, name: 'imgrec' }));
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
  const imgId = await page.evaluate(() => window.__ps.doc.id);
  await settle(page);
  await toHome(page);
  await rawPutCel(page, `${imgId}|l1|idle/down/0`);
  await rawPutCel(page, 'gone-id|l1|idle/down/0');
  check('cels exist under an image record and under a missing record', (await page.evaluate(() => window.__ps.store.countCels('gone-id'))) === 1 && (await page.evaluate((i) => window.__ps.store.countCels(i), imgId)) === 1);
  await page.evaluate(async (i) => { await window.__ps.store.deleteProject(i); await window.__ps.store.deleteProject('gone-id'); }, imgId);
  check('delete clears the cel range of a non-character record', (await page.evaluate((i) => window.__ps.store.countCels(i), imgId)) === 0);
  check('delete clears the cel range of an id with no record', (await page.evaluate(() => window.__ps.store.countCels('gone-id'))) === 0);
  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}

// ---------- Task 11: export for the game ----------
// Reads a PNG written by the app (filter 0 only): size, RGBA bytes and tEXt chunks.
function decodePng(buf) {
  let o = 8;
  let w = 0, h = 0;
  const idat = [];
  const text = {};
  const types = [];
  while (o < buf.length) {
    const len = buf.readUInt32BE(o);
    const type = buf.toString('latin1', o + 4, o + 8);
    const data = buf.subarray(o + 8, o + 8 + len);
    types.push(type);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'tEXt') { const z = data.indexOf(0); text[data.toString('latin1', 0, z)] = data.toString('latin1', z + 1); }
    o += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const px = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) raw.copy(px, y * w * 4, y * (1 + w * 4) + 1, (y + 1) * (1 + w * 4));
  return { w, h, px, text, types, filters: [...Array(h).keys()].every((y) => raw[y * (1 + w * 4)] === 0) };
}
const pngAt = (p, x, y) => [...p.px.subarray((y * p.w + x) * 4, (y * p.w + x) * 4 + 4)].join(',');
const celRgba = (page, key, x, y) => page.evaluate(([key, x, y]) => {
  const c = window.__ps.doc.layers[0].cels.get(key).get(x, y);
  return [c & 255, (c >>> 8) & 255, (c >>> 16) & 255, c >>> 24].join(',');
}, [key, x, y]);

async function charExport(b) {
  console.log(`-- charExport export for the game: one strip, batch from Home, gameId kept (${b.tag})`);
  const { browser, page, errors } = await open(b);
  await page.evaluate(() => window.__ps.newProject({ kind: 'character', name: 'Walker' }));
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
  await page.evaluate(() => window.__ps.gotoFrame('walk/right/1'));
  await pen(page, [[3, 4], [12, 4]]);
  await page.evaluate(() => window.__ps.gotoFrame('idle/down/0'));
  await pen(page, [[5, 20], [9, 20]]);
  const c34 = await celRgba(page, 'walk/right/1', 3, 4);
  check('the stroke is opaque', c34.endsWith(',255'), c34);
  await page.locator('#btn-menu').click();
  check('the menu has ส่งออกเข้าเกม for a character', (await page.locator('#menu-game').textContent()) === 'ส่งออกเข้าเกม');
  await page.locator('#menu-game').click();
  await page.locator('.game-export').waitFor();
  check('the dialog shows the hint text', (await page.locator('.field-hint:not(.id-empty)').textContent()) === 'ใช้ a–z 0–9 และ _ เช่น walker');
  check('the id is prefilled from the lower-cased name', (await page.locator('.game-id').inputValue()) === 'walker');
  await page.locator('.game-id').fill('Bad-Id');
  check('an invalid id shows the error and disables ส่งออก', await page.locator('.game-export .field-error').isVisible() && await page.locator('.mbtn.primary').isDisabled());
  await page.locator('.game-id').fill('');
  check('F7: an empty id shows the hint line (hint style, not the error) and keeps ส่งออก disabled',
    (await page.locator('.game-export .id-empty').isVisible()) && (await page.locator('.game-export .id-empty').textContent()) === 'ใส่ชื่อในเกมก่อน แล้วปุ่มส่งออกจะกดได้'
    && (await page.locator('.game-export .id-empty').getAttribute('class')).includes('field-hint') && !(await page.locator('.game-export .field-error').isVisible()) && await page.locator('.mbtn.primary').isDisabled());
  await page.locator('.game-id').fill('walker');
  check('F7: a filled id hides the empty-id line', !(await page.locator('.game-export .id-empty').isVisible()));
  check('a valid id hides the error and enables ส่งออก', !(await page.locator('.game-export .field-error').isVisible()) && !(await page.locator('.mbtn.primary').isDisabled()));
  const dl = await download(page, () => page.locator('.mbtn.primary').click());
  check('the file is walker.png', dl.name === 'walker.png', dl.name);
  const png = decodePng(fs.readFileSync(dl.file));
  fs.copyFileSync(dl.file, path.join(OUT, 'game-walker.png')); // Task 13 runs place_zombie.py on this file
  check('192x1280, chunks IHDR tEXt IDAT IEND, filter 0', png.w === 192 && png.h === 1280 && png.types.join() === 'IHDR,tEXt,IDAT,IEND' && png.filters, `${png.w}x${png.h} ${png.types}`);
  const meta = JSON.parse(png.text['pixel-studio']);
  check('the text is ASCII and parses', /^[\x00-\x7e]*$/.test(png.text['pixel-studio']) && meta.format === 'pixel-studio-sheet' && meta.version === 1);
  check('rows and the strip entry', meta.rows.length === 40 && meta.rows[10] === 'walk_right' && meta.rows[39] === 'death_down_left'
    && meta.strips.length === 1 && meta.strips[0].id === 'walker' && meta.strips[0].name === 'Walker' && meta.strips[0].template === 'human' && meta.strips[0].x === 0
    && meta.strips[0].frames.walk === 4 && meta.strips[0].mirrored.join() === 'up_left,left,down_left', JSON.stringify(meta.strips));
  check('the drawn pixel is at (35,324)', pngAt(png, 35, 324) === c34, pngAt(png, 35, 324));
  check('left is its mirror: (60,452) and the far end (51,452)', pngAt(png, 60, 452) === c34 && pngAt(png, 51, 452) === c34 && pngAt(png, 61, 452) === '0,0,0,0');
  check('idle/down/0 pixel (5,20) landed', pngAt(png, 5, 20).endsWith(',255') && pngAt(png, 5, 21) === '0,0,0,0');
  check('human walk columns 4-5 are empty', await (async () => { for (let y = 8 * 32; y < 9 * 32; y++) for (let x = 128; x < 192; x++) if (pngAt(png, x, y) !== '0,0,0,0') return false; return true; })());
  check('ส่งออก set gameId on the doc', (await page.evaluate(() => window.__ps.doc.gameId)) === 'walker');
  // gameId survives a reload (autosave after 'meta')
  await settle(page);
  await page.reload();
  await page.waitForFunction(() => window.__ps && document.body.dataset.screen === 'home');
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 1);
  await page.locator('.card-open').click();
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
  check('gameId is still walker after an IndexedDB reload', (await page.evaluate(() => window.__ps.doc.gameId)) === 'walker');
  // release-1 PNG export: the open frame, with the frame file name
  await page.evaluate(() => window.__ps.gotoFrame('walk/right/1'));
  await page.locator('#btn-menu').click();
  await page.locator('#menu-export').click();
  const png1 = await download(page, () => page.locator('.mbtn.plain', { hasText: '1×' }).click());
  check('PNG export of a character is named after the frame', png1.name === 'Walker_walk_right_1_32x32.png', png1.name);
  check('the frame PNG is 32x32', decodePng(fs.readFileSync(png1.file)).w === 32);
  // batch from Home: two characters, one file
  await page.evaluate(() => window.__ps.newProject({ kind: 'character', name: 'Brute Two' }));
  await page.waitForFunction(() => document.body.dataset.screen === 'editor' && window.__ps.doc.name === 'Brute Two');
  await pen(page, [[7, 7], [9, 7]]);
  const brute = await celRgba(page, 'idle/down/0', 7, 7);
  await settle(page);
  await toHome(page);
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 2);
  check('the Home button ส่งออกเข้าเกม shows with characters', await page.locator('#btn-game').isVisible());
  await page.locator('#btn-game').click();
  await page.locator('.game-list').waitFor();
  check('the dialog lists both characters, unchecked', (await page.locator('.game-row').count()) === 2 && (await page.locator('.game-pick:checked').count()) === 0 && await page.locator('.mbtn.primary').isDisabled());
  const row = (name) => page.locator('.game-row', { has: page.locator('.game-name', { hasText: name }) });
  check('Walker is prefilled with walker; Brute Two has no valid suggestion', (await row('Walker').locator('.game-id').inputValue()) === 'walker' && (await row('Brute Two').locator('.game-id').inputValue()) === '');
  await row('Walker').locator('.game-pick').check();
  await row('Brute Two').locator('.game-pick').check();
  check('a checked row with an empty id keeps ส่งออก disabled', await page.locator('.mbtn.primary').isDisabled());
  check('F7: a ticked row with an empty id shows the one hint line', (await page.locator('.game-list .id-empty:visible').count()) === 1 && (await page.locator('.game-list .id-empty').textContent()) === 'ตัวที่ติ๊กไว้ต้องมีชื่อในเกมทุกตัว');
  await row('Brute Two').locator('.game-id').fill('walker');
  check('a duplicate id is flagged and disables ส่งออก', await row('Brute Two').locator('.field-error').isVisible() && await page.locator('.mbtn.primary').isDisabled());
  await row('Brute Two').locator('.game-id').fill('brute');
  check('unique valid ids enable ส่งออก', !(await page.locator('.mbtn.primary').isDisabled()));
  check('F7: the empty-id line is gone once every ticked id is filled', (await page.locator('.game-list .id-empty:visible').count()) === 0);
  // F1: the batch must not rewrite records, and must run under the busy guard
  const snap = () => page.evaluate(async () => {
    const out = {};
    for (const p of await window.__ps.store.listProjects()) {
      const d = await window.__ps.store.loadProject(p.id);
      out[p.name] = JSON.stringify(d.layers.map((L) => [L.id, L.name, L.visible, L.opacity])) + '/' + (await window.__ps.store.countCels(p.id));
    }
    return out;
  });
  const snapBefore = await snap();
  await page.evaluate(() => {
    const st = window.__ps.store;
    window.__saves = 0; window.__loads = 0;
    const save = st.saveProject, load = st.loadProject;
    st.saveProject = (...a) => { window.__saves++; return save(...a); };
    st.loadProject = async (...a) => { window.__loads++; await new Promise((r) => setTimeout(r, 500)); return load(...a); };
  });
  const dl2 = await download(page, async () => {
    await page.locator('.mbtn.primary').click();
    await page.waitForTimeout(150);
    await page.locator('.card-open').first().click(); // the modal closed; Home is live but the batch holds the guard
    await page.waitForTimeout(800);
    check('F1: a card tap during the batch does not open the editor', (await page.evaluate(() => document.body.dataset.screen)) === 'home');
  });
  check('the batch file is named pixel-studio-game-YYYYMMDD.png', /^pixel-studio-game-\d{8}\.png$/.test(dl2.name), dl2.name);
  const p2 = decodePng(fs.readFileSync(dl2.file));
  const m2 = JSON.parse(p2.text['pixel-studio']);
  check('384x1280 with two strips at x 0 and 192', p2.w === 384 && p2.h === 1280 && m2.strips.length === 2 && m2.strips[0].x === 0 && m2.strips[1].x === 192, `${p2.w}x${p2.h} ${JSON.stringify(m2.strips.map((s) => [s.id, s.x]))}`);
  const bi = m2.strips.findIndex((s) => s.id === 'brute');
  const wi = m2.strips.findIndex((s) => s.id === 'walker');
  check('each strip holds its own character', bi >= 0 && wi >= 0 && pngAt(p2, m2.strips[bi].x + 7, 7) === brute && pngAt(p2, m2.strips[wi].x + 7, 7) === '0,0,0,0' && pngAt(p2, m2.strips[wi].x + 35, 324) === c34);
  check('F1: the batch never calls saveProject', (await page.evaluate(() => window.__saves)) === 0, String(await page.evaluate(() => window.__saves)));
  check('F1: the batch leaves every record\'s layers and cels unchanged', JSON.stringify(await snap()) === JSON.stringify(snapBefore));
  check('the new id was saved on the project', (await page.evaluate(async () => {
    const list = await window.__ps.store.listProjects();
    const p = list.find((x) => x.name === 'Brute Two');
    const d = await window.__ps.store.loadProject(p.id);
    return `${p.gameId}/${d.gameId}`;
  })) === 'brute/brute');
  // F1(b): no CompressionStream -> refuse before loading anything
  await page.evaluate(() => { window.__loads = 0; window.__cs = window.CompressionStream; window.CompressionStream = undefined; });
  await page.locator('#btn-game').click();
  await page.locator('.game-list').waitFor();
  await page.locator('.game-row').first().locator('.game-pick').check();
  if ((await page.locator('.mbtn.primary').isDisabled())) await page.locator('.game-row').first().locator('.game-id').fill('zz_test');
  await page.locator('.mbtn.primary').click();
  await page.waitForTimeout(300);
  check('F1: without compression nothing is loaded and the owner is told', (await page.evaluate(() => window.__loads)) === 0 && (await page.locator('.toast').allTextContents()).join('').includes('ต้องอัปเดต'));
  await page.evaluate(() => { window.CompressionStream = window.__cs; });
  // X1: duplicate shows a working message, and a second tap during the copy does nothing
  check('X1 setup: two cards before duplicating', (await page.locator('.card').count()) === 2);
  await page.evaluate(() => {
    const card = [...document.querySelectorAll('.card')].find((c) => c.textContent.includes('Walker'));
    for (let i = 0; i < 2; i++) { card.querySelector('.card-more').click(); document.querySelector('.card-pop .pop-item.dup').click(); }
  });
  check('X1: the working message shows at once', (await page.locator('.toast', { hasText: 'กำลังทำสำเนา…' }).count()) >= 1);
  await page.waitForFunction(() => document.querySelectorAll('.card').length >= 3, null, { timeout: 15000 });
  await page.waitForTimeout(2500);
  check('X1: two quick duplicate taps make exactly one copy', (await page.locator('.card').count()) === 3, String(await page.locator('.card').count()));
  // an image doc keeps its release-1 file name and the Home button hides with no characters
  await page.evaluate(() => window.__ps.newProject({ w: 16, h: 16, name: 'pic' }));
  await page.waitForFunction(() => document.body.dataset.screen === 'editor' && window.__ps.doc.name === 'pic');
  await pen(page, [[2, 2], [6, 2]]);
  await page.locator('#btn-menu').click();
  check('an image doc has no ส่งออกเข้าเกม in the menu', (await page.locator('#menu-game').count()) === 0);
  await page.locator('#menu-export').click();
  const pngImg = await download(page, () => page.locator('.mbtn.plain', { hasText: '1×' }).click());
  check('an image doc keeps pic_16x16.png', pngImg.name === 'pic_16x16.png', pngImg.name);
  check('no console errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  {
    const f = await open(b);
    await f.page.evaluate(() => window.__ps.newProject({ w: 16, h: 16, name: 'solo' }));
    await f.page.waitForFunction(() => document.body.dataset.screen === 'editor');
    await settle(f.page);
    await toHome(f.page);
    check('no ส่งออกเข้าเกม button when there is no character', !(await f.page.locator('#btn-game').isVisible()));
    await f.browser.close();
  }
}

// A layer id that contains '|' (restored from a file) is a valid layer: its frames survive save -> reload -> save -> reload.
async function charPipeId(b) {
  console.log(`-- charPipeId layer id with a bar keeps its frames across two saves (${b.tag})`);
  const { browser, page, errors } = await open(b);
  await page.evaluate(() => window.__ps.newProject({ kind: 'character', name: 'pipe' }));
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
  await page.evaluate(() => { window.__ps.doc.layers[0].id = 'a|b'; });
  await pen(page, [[4, 6], [12, 6]]);
  const first = await allCels(page);
  await settle(page);
  await toHome(page);
  await page.reload();
  await page.waitForFunction(() => window.__ps && document.body.dataset.screen === 'home');
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 1);
  await openCard(page, 'pipe');
  check('the frame of a layer whose id contains a bar loads', (await page.evaluate(() => window.__ps.doc.layers[0].id)) === 'a|b' && sameCels(await allCels(page), first));
  await page.evaluate(() => window.__ps.gotoFrame('walk/right/2'));
  await pen(page, [[4, 10], [12, 10]]);
  const both = await allCels(page);
  await settle(page);
  await toHome(page);
  await page.reload();
  await page.waitForFunction(() => window.__ps && document.body.dataset.screen === 'home');
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 1);
  await openCard(page, 'pipe');
  check('after a second save and reload both frames are still there', Object.keys(both).length === 2 && sameCels(await allCels(page), both));
  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}

try {
  for (const b of BROWSERS) {
    console.log(`== ${b.tag}`);
    for (const s of [s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, s12, s13, charStore, charStrip, charDirs, charPreview, charGrid, charHome, charStray, charPipeId, charExport]) {
      if (process.env.E2E_ONLY && s.name !== process.env.E2E_ONLY) continue; // e.g. E2E_ONLY=charExport node tests/e2e/run.mjs
      try { await s(b); } catch (err) { failures++; console.log(`  FAIL ${s.name} threw: ${err.message.split('\n')[0]}`); }
    }
  }
} finally {
  await server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(`\ne2e: ${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
