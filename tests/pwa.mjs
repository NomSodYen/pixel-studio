// Task 8 headless checks: service worker (online + offline), PNG export exactness, backup,
// restore, reminder, in-memory backup. Usage: node tests/pwa.mjs   (npm run pwa)
import { chromium, webkit, devices } from 'playwright';
import { startServer } from './serve.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'out');
fs.mkdirSync(OUT, { recursive: true });
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-pwa-'));
const server = await startServer(0);
const base = `http://127.0.0.1:${server.port}`;
let failures = 0;
const check = (label, cond, extra = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${label}${extra ? ' ' + extra : ''}`);
};
const BUILD = /BUILD = '([^']+)'/.exec(fs.readFileSync(path.join(HERE, '../js/version.js'), 'utf8'))[1];

async function newPage(launcher, ctxOpts, { init } = {}) {
  const browser = await launcher.launch({ headless: true });
  const ctx = await browser.newContext({ acceptDownloads: true, ...ctxOpts });
  await ctx.addInitScript(() => { try { localStorage.setItem('ps.onboarded', '1'); } catch { /* ignore */ } });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/storage unavailable/.test(m.text())) errors.push('console: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  return { browser, ctx, page, errors };
}
const ready = async (page, qs = '?test=1') => {
  await page.goto(`${base}/${qs}`);
  await page.waitForFunction(() => window.__ps, null, { timeout: 8000 });
};
const download = async (page, trigger) => {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), trigger()]);
  const file = path.join(TMP, dl.suggestedFilename());
  await dl.saveAs(file);
  return { name: dl.suggestedFilename(), file };
};
const shot = async (page, name) => { await page.screenshot({ path: path.join(OUT, name) }); console.log('  shot', name); };
const newProject = (page, w, h, name) => page.evaluate(([w, h, name]) => window.__ps.newProject({ w, h, name }), [w, h, name]);
const goHome = async (page) => {
  await page.evaluate(() => window.__ps.goHome());
  await page.waitForFunction(() => document.body.dataset.screen === 'home');
};
const cardNames = (page) => page.locator('.card-name').allTextContents();

// ---------- 1. service worker ----------
async function swChecks() {
  console.log('== service worker (chromium)');
  const { browser, ctx, page, errors } = await newPage(chromium, { viewport: { width: 1366, height: 768 } });
  await ready(page, '?test=1');
  check('?test=1 without ?sw=1 registers nothing', (await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)) === 0);

  await page.goto(`${base}/?test=1&sw=1`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForFunction(() => window.__ps);
  check('serviceWorker.controller is set after reload (?sw=1)', await page.evaluate(() => !!navigator.serviceWorker.controller));
  const keys = await page.evaluate(() => caches.keys());
  check(`cache named pixel-studio-${BUILD}`, keys.includes(`pixel-studio-${BUILD}`), JSON.stringify(keys));
  const cached = await page.evaluate(async (k) => (await (await caches.open(k)).keys()).length, `pixel-studio-${BUILD}`);
  check('precache holds the app files', cached >= 40, `(${cached})`);

  await ctx.setOffline(true);
  await page.reload();
  await page.waitForFunction(() => window.__ps, null, { timeout: 8000 });
  check('offline reload still loads the app', await page.evaluate(() => document.body.dataset.screen === 'home' || document.body.dataset.screen === 'editor'));
  await newProject(page, 16, 16, 'offline');
  check('offline: editor opens and canvas exists', (await page.evaluate(() => window.__ps.doc.w)) === 16 && await page.locator('#toolbar').isVisible());
  check('offline: font and palette strip load from cache', await page.evaluate(() => document.fonts.check('22px Departure')) && (await page.evaluate(() => document.querySelectorAll('#bottombar .sw, #bottombar button').length)) > 3);
  await ctx.setOffline(false);

  const mf = await page.evaluate(async () => (await fetch('manifest.webmanifest')).json());
  check('manifest served, colours are --bunker', mf.theme_color === '#20241b' && mf.background_color === '#20241b');
  check('theme-color + apple meta + touch icon present', await page.evaluate(() =>
    document.querySelector('meta[name="theme-color"]').content === '#20241b'
    && document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]').content === 'black-translucent'
    && document.querySelector('meta[name="apple-mobile-web-app-capable"]').content === 'yes'
    && !!document.querySelector('link[rel="apple-touch-icon"]')));
  check('sw: no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}

// ---------- 2. export, backup, restore (chromium) ----------
async function fileChecks() {
  console.log('== export / backup / restore (chromium)');
  const { browser, page, errors } = await newPage(chromium, { viewport: { width: 1366, height: 768 } });
  await ready(page);
  await newProject(page, 4, 3, 'ลังไม้/ทดสอบ');
  await page.evaluate(() => {
    const L = window.__ps.doc.layers[0];
    L.img.set(1, 1, 0xff0000ff); // opaque red (ABGR packing: r=255)
    L.img.set(3, 2, ((128 << 24) | (255 << 8)) >>> 0); // half-transparent green
    L.img.set(0, 2, ((37 << 24) | (50 << 16) | (100 << 8) | 200) >>> 0); // alpha 37 (canvas would premultiply it)
    window.__ps.view.markDirty();
  });
  await page.locator('#btn-menu').click();
  check('menu has export, backup and restore rows (no "soon")', (await page.locator('#menu-export').isVisible()) && (await page.locator('#menu-backup').isVisible()) && (await page.locator('#menu-restore').isVisible()) && (await page.locator('.menu-pop .soon').count()) === 0);
  await shot(page, '8-menu-chromium.png');
  await page.locator('#menu-export').click();
  await page.waitForSelector('.modal');
  check('export dialog offers 1x and the 2048-px view size (4x3 doc -> 512x)', (await page.locator('.modal-actions .mbtn').allTextContents()).join('|') === 'ยกเลิก|ขนาดจริง 1×|ขยาย 512×');
  check('export dialog explains 1x looks soft in Photos', (await page.locator('.modal-body').textContent()).includes('2048×1536'));
  await shot(page, '8-export-dialog-chromium.png');
  const big = await download(page, () => page.locator('.mbtn.primary').click());
  check('big file name strips / and keeps Thai', big.name === 'ลังไม้ทดสอบ_4x3_512x.png', big.name);
  const K = 512;
  const decode = (file) => page.evaluate(async ([b64, k]) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const cv = new OffscreenCanvas(bmp.width, bmp.height);
    const g = cv.getContext('2d');
    g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, bmp.width, bmp.height).data;
    const at = (x, y) => Array.from(d.slice((y * bmp.width + x) * 4, (y * bmp.width + x) * 4 + 4));
    return { w: bmp.width, h: bmp.height, at: null, samples: { a: at(k, k), b: at(2 * k - 1, 2 * k - 1), c: at(k - 1, k), d: at(2 * k, k), e: at(k, 2 * k), f: at(0, 0), g: at(3 * k, 2 * k), h: at(4 * k - 1, 3 * k - 1) } };
  }, [fs.readFileSync(file).toString('base64'), K]);
  const d8 = await decode(big.file);
  const s = d8.samples;
  const eq = (a, b) => a.join() === b.join();
  check('big PNG is 2048x1536', d8.w === 2048 && d8.h === 1536, `${d8.w}x${d8.h}`);
  check('big: first red block corners are exactly 255,0,0,255', eq(s.a, [255, 0, 0, 255]) && eq(s.b, [255, 0, 0, 255]), JSON.stringify([s.a, s.b]));
  check('big: block edges are sharp (neighbours transparent)', s.c[3] === 0 && s.d[3] === 0 && s.e[3] === 0, JSON.stringify([s.c, s.d, s.e]));
  check('big: untouched corner is transparent; half-alpha block is uniform', s.f[3] === 0 && eq(s.g, s.h) && s.g[3] === 128 && s.g[1] >= 253, JSON.stringify([s.g, s.h]));
  // raw PNG bytes: alpha 37 must survive untouched (a canvas round trip would alter the colour)
  const rawPx = (file, x, y) => {
    const png = fs.readFileSync(file);
    let o = 8; const idat = []; let w = 0;
    while (o < png.length) {
      const len = png.readUInt32BE(o); const type = png.toString('latin1', o + 4, o + 8);
      if (type === 'IHDR') w = png.readUInt32BE(o + 8);
      if (type === 'IDAT') idat.push(png.subarray(o + 8, o + 8 + len));
      o += 12 + len;
    }
    const raw = zlib.inflateSync(Buffer.concat(idat));
    const i = y * (1 + w * 4) + 1 + x * 4;
    return [...raw.subarray(i, i + 4)];
  };
  check('big export: alpha-37 pixel is byte-exact (200,100,50,37) across its whole block', eq(rawPx(big.file, 0, 2 * K), [200, 100, 50, 37]) && eq(rawPx(big.file, K - 1, 3 * K - 1), [200, 100, 50, 37]), JSON.stringify(rawPx(big.file, 3, 2 * K + 2)));
  await page.locator('#btn-menu').click();
  await page.locator('#menu-export').click();
  await page.waitForSelector('.modal');
  const small = await download(page, () => page.locator('.mbtn', { hasText: 'ขนาดจริง 1×' }).click());
  const d1 = await decode(small.file);
  check('1x export: alpha-37 pixel exact', eq(rawPx(small.file, 0, 2), [200, 100, 50, 37]));
  check('1x file name and size', small.name === 'ลังไม้ทดสอบ_4x3.png' && d1.w === 4 && d1.h === 3, small.name);
  check('1x: pixel (1,1) is red', eq(await page.evaluate(async (b64) => {
    const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/png' }));
    const g = new OffscreenCanvas(4, 3).getContext('2d'); g.drawImage(bmp, 0, 0);
    return Array.from(g.getImageData(1, 1, 1, 1).data);
  }, fs.readFileSync(small.file).toString('base64')), [255, 0, 0, 255]));
  check('export toast shown', (await page.locator('.toast').count()) === 1);

  // empty name fallback through the real UI path is unit-tested; here: backup from home with 3 projects
  await newProject(page, 8, 8, 'สอง');
  await newProject(page, 16, 16, 'สาม');
  await goHome(page);
  check('home lists 3 projects', (await cardNames(page)).length === 3);
  check('home has สำรองงาน and กู้งานจากไฟล์ buttons', (await page.locator('#btn-backup').textContent()) === 'สำรองงาน' && (await page.locator('#btn-restore').textContent()) === 'กู้งานจากไฟล์');
  check('reminder shows with exact copy (never backed up)', (await page.locator('#backup-remind .remind-text').textContent()) === 'ยังไม่ได้สำรองงานมา 3 วัน — กด สำรองงาน เพื่อเก็บเป็นไฟล์' && await page.locator('#backup-remind').isVisible());
  await shot(page, '8-home-reminder-chromium.png');
  await page.locator('#backup-remind .remind-btn.plain').click();
  check('ไว้ก่อน hides the reminder for the session', await page.locator('#backup-remind').isHidden());
  const date = new Date();
  const ymd = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
  const bk = await download(page, () => page.locator('#btn-backup').click());
  check('backup file name pixel-studio-backup-YYYYMMDD.pxsb', bk.name === `pixel-studio-backup-${ymd}.pxsb`, bk.name);
  const backupText = fs.readFileSync(bk.file, 'utf8');
  const parsed = JSON.parse(backupText);
  check('backup holds all 3 projects', parsed.format === 'pxs-backup' && parsed.projects.length === 3);
  check('lastBackupAt stored', (await page.evaluate(() => Number(localStorage.getItem('ps.lastBackupAt')))) > Date.now() - 60000);
  check('backup toast', (await page.locator('.toast').textContent()) === 'สำรองแล้ว 3 งาน');

  // reminder rules: reload -> not due (fresh backup); old backup -> due again
  await page.evaluate(() => localStorage.setItem('ps.lastBackupAt', String(Date.now() - 4 * 86400000)));
  await ready(page);
  await page.waitForFunction(() => document.body.dataset.screen === 'home');
  check('after reload an old (4 day) backup shows the reminder again', await page.locator('#backup-remind').isVisible());
  await page.evaluate(() => localStorage.setItem('ps.lastBackupAt', String(Date.now() - 86400000)));
  await ready(page);
  await page.waitForFunction(() => document.body.dataset.screen === 'home');
  check('a 1 day old backup shows no reminder', await page.locator('#backup-remind').isHidden());

  // restore: delete everything, restore, ids match; again -> copies
  const pick = async (file) => {
    const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#btn-restore').click()]);
    await fc.setFiles(file);
  };
  await page.evaluate(async () => { for (const p of await window.__ps.store.listProjects()) await window.__ps.store.deleteProject(p.id); await window.__ps.home.refresh(); });
  check('store emptied', (await cardNames(page)).length === 0);
  await pick(bk.file);
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 3);
  check('restore brings back 3 projects with original names', (await cardNames(page)).sort().join('|') === ['สอง', 'สาม', 'ลังไม้/ทดสอบ'].sort().join('|'), (await cardNames(page)).join('|'));
  check('restore toast', (await page.locator('.toast').textContent()) === 'กู้คืนแล้ว 3 งาน');
  await pick(bk.file);
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 6);
  const names = await cardNames(page);
  check('second restore makes copies named "(กู้คืน)"', names.filter((n) => n.endsWith(' (กู้คืน)')).length === 3, names.join('|'));
  const ids = await page.evaluate(async () => (await window.__ps.store.listProjects()).map((p) => p.id));
  check('ids are unique', new Set(ids).size === 6);

  // a backup with one broken project: partial restore + exact toast
  const bad = JSON.parse(backupText);
  bad.projects[1].doc.layers = 'nope';
  const badFile = path.join(TMP, 'broken.pxsb');
  fs.writeFileSync(badFile, JSON.stringify(bad));
  await page.evaluate(async () => { for (const p of await window.__ps.store.listProjects()) await window.__ps.store.deleteProject(p.id); await window.__ps.home.refresh(); });
  await pick(badFile);
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 2);
  check('broken project skipped, toast says so', (await page.locator('.toast').textContent()) === 'กู้คืนแล้ว 2 งาน · ข้าม 1 ไฟล์ที่เสีย', await page.locator('.toast').textContent());
  // single .pxs file
  const pxs = await page.evaluate(async () => {
    const { serializeDoc } = await import('/js/core/pxs.js');
    const { createDoc } = await import('/js/core/doc.js');
    return serializeDoc(createDoc({ w: 5, h: 5, name: 'เดี่ยว' }));
  });
  const pxsFile = path.join(TMP, 'one.pxs');
  fs.writeFileSync(pxsFile, pxs);
  await pick(pxsFile);
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 3);
  check('a single .pxs file is imported', (await cardNames(page)).includes('เดี่ยว'));
  // garbage file
  const junk = path.join(TMP, 'junk.pxs');
  fs.writeFileSync(junk, 'hello');
  await pick(junk);
  await page.waitForFunction(() => document.querySelector('.toast')?.textContent === 'ไฟล์นี้ไม่ใช่งานของ Pixel Studio', null, { timeout: 5000 }).catch(() => {});
  check('garbage file shows a Thai error and changes nothing', (await page.locator('.toast').textContent()) === 'ไฟล์นี้ไม่ใช่งานของ Pixel Studio' && (await cardNames(page)).length === 3, await page.locator('.toast').textContent());
  check('files: no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}

// ---------- 2b. new version while the app is open ----------
async function updateChecks() {
  console.log('== update flow (chromium)');
  const { browser, page, errors } = await newPage(chromium, { viewport: { width: 1366, height: 768 } });
  await page.goto(`${base}/?test=1&sw=1`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForFunction(() => window.__ps && navigator.serviceWorker.controller);
  check('no update row on the first load', (await page.locator('#update-row').count()) === 0);
  const NEW = BUILD + '-next';
  server.override('/sw.js', (b) => Buffer.from(b.toString('utf8').replace(`const BUILD = '${BUILD}'`, `const BUILD = '${NEW}'`)));
  await page.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); await r.update(); });
  await page.waitForSelector('#update-row', { timeout: 10000 });
  check('update row appears with the Thai copy', (await page.locator('#update-row').textContent()) === 'มีเวอร์ชันใหม่ — แตะเพื่อเปิดใหม่');
  await page.waitForFunction((k) => caches.keys().then((ks) => ks.length === 1 && ks[0] === k), `pixel-studio-${NEW}`, { timeout: 10000 });
  check('old cache deleted, new cache present', true);
  await shot(page, '8-update-row-chromium.png');
  server.override('/sw.js', null);
  await page.evaluate(() => window.__ps.newProject({ w: 8, h: 8, name: 'u' }));
  await page.locator('#update-row').click();
  await page.waitForFunction(() => document.body.dataset.screen === 'home', null, { timeout: 10000 }).catch(() => {});
  check('tapping it saves and reloads (project survives, row gone)', (await page.locator('#update-row').count()) === 0 && (await page.evaluate(async () => (await window.__ps.store.listProjects()).some((p) => p.name === 'u'))));
  check('update: no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}

// ---------- 3. in-memory mode: banner button backs up ----------
async function memoryChecks(label, launcher, ctxOpts, tag) {
  console.log(`== in-memory backup (${label})`);
  const { browser, page, errors } = await newPage(launcher, ctxOpts, {
    init: () => { IDBFactory.prototype.open = function () { throw new DOMException('blocked', 'SecurityError'); }; },
  });
  await ready(page);
  check('banner has a สำรองงาน button', (await page.locator('#banner .banner-btn').textContent()) === 'สำรองงาน' && (await page.locator('#banner .banner-text').textContent()).includes('งานจะหายเมื่อปิดแอป'));
  await page.evaluate(() => { window.__ps.doc.layers[0].img.set(2, 2, 0xff00ff00); window.__ps.doc.name = 'ในหน่วยความจำ'; });
  if (tag === 'webkit') await shot(page, '8-banner-backup-webkit.png');
  const bk = await download(page, () => page.locator('#banner .banner-btn').click());
  const p = JSON.parse(fs.readFileSync(bk.file, 'utf8'));
  check('in-memory backup holds the open project', bk.name.endsWith('.pxsb') && p.projects.length === 1 && p.projects[0].doc.name === 'ในหน่วยความจำ');
  await page.locator('#btn-menu').click();
  await page.locator('#menu-restore').click();
  await page.waitForSelector('.toast');
  check('restore in memory mode explains itself', (await page.locator('.toast').textContent()) === 'กู้งานไม่ได้ เพราะยังไม่มีที่เก็บงานในเครื่อง');
  check(`memory(${tag}): no page errors`, errors.length === 0, errors.join(' | '));
  await browser.close();
}

// ---------- 4. share sheet path (iPad): navigator.share gets the file ----------
async function shareChecks() {
  console.log('== share sheet path (webkit iPad, share stubbed)');
  const { browser, page, errors } = await newPage(webkit, { ...devices['iPad Pro 11 landscape'] }, {
    init: () => {
      window.__shared = [];
      navigator.canShare = (d) => !!(d && d.files && d.files.length);
      navigator.share = async (d) => { window.__shared.push(d.files.map((f) => ({ name: f.name, type: f.type, size: f.size }))); };
    },
  });
  await ready(page);
  await newProject(page, 8, 8, 'แชร์');
  await page.evaluate(() => window.__ps.doBackup());
  const shared = await page.evaluate(() => window.__shared);
  check('backup goes through navigator.share with the .pxsb file', shared.length === 1 && shared[0][0].name.endsWith('.pxsb') && shared[0][0].size > 50, JSON.stringify(shared));
  check('lastBackupAt stored after sharing', (await page.evaluate(() => Number(localStorage.getItem('ps.lastBackupAt')))) > 0);
  await page.evaluate(() => { localStorage.removeItem('ps.lastBackupAt'); navigator.share = async () => { throw new DOMException('x', 'AbortError'); }; });
  await page.evaluate(() => window.__ps.doBackup());
  check('cancelled share sheet does not count as a backup', (await page.evaluate(() => localStorage.getItem('ps.lastBackupAt'))) === null);
  check('share: no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}

// ---------- 5. screenshots on iPad profiles ----------
async function shots() {
  console.log('== screenshots (webkit)');
  for (const [tag, opts] of [['landscape', devices['iPad Pro 11 landscape']], ['portrait', devices['iPad Pro 11']]]) {
    const { browser, page } = await newPage(webkit, { ...opts });
    await ready(page);
    await newProject(page, 32, 32, 'ลังไม้');
    await page.evaluate(() => { const L = window.__ps.doc.layers[0]; for (let i = 4; i < 28; i++) { L.img.set(i, 4, 0xff3dabf2); L.img.set(i, 27, 0xff3dabf2); } window.__ps.view.markDirty(); });
    await page.waitForTimeout(600);
    await newProject(page, 16, 16, 'ปืน');
    await page.waitForTimeout(600);
    await goHome(page);
    await shot(page, `8-home-reminder-${tag}.png`);
    await page.evaluate(() => window.__ps.openProject(document.querySelector('.card').dataset.id));
    await page.waitForFunction(() => document.body.dataset.screen === 'editor');
    await page.waitForTimeout(500); // let the open dissolve finish
    await page.locator('#btn-menu').click();
    await page.waitForTimeout(400); // popover animation
    await shot(page, `8-menu-${tag}.png`);
    await page.locator('#menu-export').click();
    await page.waitForSelector('.modal');
    await shot(page, `8-export-${tag}.png`);
    await browser.close();
  }
}

try {
  await swChecks();
  await fileChecks();
  await updateChecks();
  await memoryChecks('chromium', chromium, { viewport: { width: 1366, height: 768 } }, 'chromium');
  await memoryChecks('webkit iPad', webkit, { ...devices['iPad Pro 11 landscape'] }, 'webkit');
  await shareChecks();
  await shots();
} catch (e) {
  console.error(e);
  failures++;
} finally {
  await server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(failures ? `FAILED (${failures})` : 'ALL OK');
process.exit(failures ? 1 : 0);
