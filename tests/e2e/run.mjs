// End-to-end suite: every scenario on WebKit (iPad Pro 11 landscape) and Chromium (1366x768), headless.
// Usage: node tests/e2e/run.mjs   (npm run e2e). Starts tests/serve.mjs itself and stops it at the end.
import { chromium, webkit, devices } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../serve.mjs';
import { parseBackup } from '../../js/core/pxs.js';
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
async function open(b, { storage = true, url = `${base}/?test=1` } = {}) {
  const browser = await b.launcher.launch({ headless: true });
  const ctx = await browser.newContext({ ...b.opts, acceptDownloads: true });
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
const twoFingerTap = (page) => touch(page, [{ id: 21, path: [[-30, 0]] }, { id: 22, path: [[30, 0]] }]);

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

try {
  for (const b of BROWSERS) {
    console.log(`== ${b.tag}`);
    for (const s of [s1, s2, s3, s4, s5, s6, s7]) {
      try { await s(b); } catch (err) { failures++; console.log(`  FAIL ${s.name} threw: ${err.message.split('\n')[0]}`); }
    }
  }
} finally {
  await server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(`\ne2e: ${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
