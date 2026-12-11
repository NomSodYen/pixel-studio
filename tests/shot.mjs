// Headless screenshot + scripted assertions for the editor core (Task 7a).
// Usage: node tests/shot.mjs   (Chromium 1366x768 + WebKit iPad Pro 11 landscape)
import { chromium, webkit, devices } from 'playwright';
import { startServer } from './serve.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'out');
fs.mkdirSync(OUT, { recursive: true });

const server = await startServer(0);
const base = `http://127.0.0.1:${server.port}`;
let failures = 0;

function check(label, cond, extra = '') {
  if (!cond) failures++;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${label}${extra ? ' ' + extra : ''}`);
}

// Runs in the page: fire a synthetic pen stroke through canvas pixel coordinates.
async function penStroke(page, pts) {
  await page.evaluate((pts) => {
    const ws = document.getElementById('workspace');
    const r = ws.getBoundingClientRect();
    const v = window.__ps.view.view;
    const at = ([px, py]) => ({ clientX: r.left + v.panX + (px + 0.5) * v.zoom, clientY: r.top + v.panY + (py + 0.5) * v.zoom });
    const fire = (type, p, buttons) => ws.dispatchEvent(new PointerEvent(type, {
      pointerId: 7, pointerType: 'pen', isPrimary: true, bubbles: true, cancelable: true,
      buttons, button: type === 'pointermove' ? -1 : 0, pressure: 0.5, ...at(p),
    }));
    fire('pointerdown', pts[0], 1);
    for (const p of pts.slice(1)) fire('pointermove', p, 1);
    fire('pointerup', pts[pts.length - 1], 0);
  }, pts);
}

async function twoFingerTap(page) {
  await page.evaluate(() => {
    const ws = document.getElementById('workspace');
    const r = ws.getBoundingClientRect();
    const fire = (type, id, dx) => ws.dispatchEvent(new PointerEvent(type, {
      pointerId: id, pointerType: 'touch', isPrimary: id === 21, bubbles: true, cancelable: true,
      buttons: type === 'pointerup' ? 0 : 1, button: 0,
      clientX: r.left + r.width / 2 + dx, clientY: r.top + r.height / 2,
    }));
    fire('pointerdown', 21, -30); fire('pointerdown', 22, 30);
    fire('pointerup', 21, -30); fire('pointerup', 22, 30);
  });
}


// One synthetic pen event at canvas pixel centre (px,py) (type: pointerdown/move/up/cancel, lostpointercapture).
async function pen(page, type, [px, py], id = 7) {
  await page.evaluate(([type, px, py, id]) => {
    const ws = document.getElementById('workspace'), r = ws.getBoundingClientRect(), v = window.__ps.view.view;
    ws.dispatchEvent(new PointerEvent(type, {
      pointerId: id, pointerType: 'pen', isPrimary: true, bubbles: true, cancelable: true,
      buttons: type === 'pointerup' || type === 'pointercancel' || type === 'lostpointercapture' ? 0 : 1, button: type === 'pointermove' ? -1 : 0, pressure: 0.5,
      clientX: r.left + v.panX + (px + 0.5) * v.zoom, clientY: r.top + v.panY + (py + 0.5) * v.zoom,
    }));
  }, [type, px, py, id]);
}
const reset = (page) => page.evaluate(() => {
  const L = window.__ps.doc.layers[0]; L.img.data.fill(0); window.__ps.history.clear(); window.__ps.view.fit(); window.__ps.view.markDirty();
});
const px = (page, x, y) => page.evaluate(([x, y]) => (window.__ps.doc.layers[0].img.get(x, y) >>> 24) !== 0, [x, y]);
const wheel = (page, deltaY, n = 1, deltaMode = 0) => page.evaluate(([deltaY, n, deltaMode]) => {
  const ws = document.getElementById('workspace'), r = ws.getBoundingClientRect();
  for (let i = 0; i < n; i++) ws.dispatchEvent(new WheelEvent('wheel', { deltaY, deltaMode, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true }));
}, [deltaY, n, deltaMode]);
const zoomOf = (page) => page.evaluate(() => window.__ps.view.view.zoom);

const count = (page) => page.evaluate(() => window.__ps.doc.layers[window.__ps.doc.active].img.data.reduce((n, c) => n + ((c >>> 24) !== 0 ? 1 : 0), 0));

async function run(name, launcher, contextOpts, file) {
  console.log(`== ${name}`);
  const browser = await launcher.launch({ headless: true });
  const ctx = await browser.newContext(contextOpts);
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('response', (r) => { if (r.status() >= 400) errors.push(`http ${r.status()}: ${r.url()}`); });

  await page.goto(`${base}/?test=1`);
  await page.waitForFunction(() => window.__ps, null, { timeout: 5000 }).catch(() => {});
  const ready = await page.evaluate(() => !!window.__ps);
  check('__ps exposed with ?test=1', ready);
  if (!ready) { console.log(errors.join('\n')); failures++; await browser.close(); return; }

  const info = await page.evaluate(() => {
    const v = window.__ps.view.view, ws = document.getElementById('workspace').getBoundingClientRect();
    const cv = document.getElementById('canvas');
    return { zoom: v.zoom, panX: v.panX, panY: v.panY, w: window.__ps.doc.w, h: window.__ps.doc.h, ww: ws.width, wh: ws.height,
      cw: cv.clientWidth, ch: cv.clientHeight, cbw: cv.width, dpr: devicePixelRatio, tool: window.__ps.tool };
  });
  check('doc is 32x32', info.w === 32 && info.h === 32);
  check('zoom is integer >= 8', Number.isInteger(info.zoom) && info.zoom >= 8, `zoom=${info.zoom}`);
  check('canvas covers workspace', Math.abs(info.cw - info.ww) < 1 && Math.abs(info.ch - info.wh) < 1);
  check('canvas backing store at devicePixelRatio', Math.abs(info.cbw - Math.round(info.ww * info.dpr)) <= 1);
  const cx = info.panX + (info.w * info.zoom) / 2, cy = info.panY + (info.h * info.zoom) / 2;
  check('doc centered', Math.abs(cx - info.ww / 2) <= 1 && Math.abs(cy - info.wh / 2) <= 1);
  check('default tool is pen', info.tool === 'pen');
  check('empty before drawing', (await count(page)) === 0);

  await penStroke(page, [[6, 10], [8, 11], [10, 12], [14, 12], [18, 10], [22, 8], [25, 8]]);
  const drawn = await count(page);
  check('pen stroke put pixels on active layer', drawn > 5, `pixels=${drawn}`);
  check('stroke is one undo step', await page.evaluate(() => window.__ps.history.undoStack.length === 1));
  await page.waitForTimeout(100);
  await page.screenshot({ path: path.join(OUT, file) });

  await twoFingerTap(page);
  check('two-finger tap undoes the stroke', (await count(page)) === 0);
  await page.keyboard.press('Control+Shift+Z');
  check('Ctrl+Shift+Z redoes', (await count(page)) === drawn);
  await page.keyboard.press('Control+z');
  check('Ctrl+Z undoes', (await count(page)) === 0);
  await page.keyboard.press('Control+y');
  check('Ctrl+Y redoes', (await count(page)) === drawn);

  // keyboard shortcuts
  await page.keyboard.press('e');
  check('E selects eraser', (await page.evaluate(() => window.__ps.tool)) === 'eraser');
  await page.keyboard.press('b');
  check('B selects pen', (await page.evaluate(() => window.__ps.tool)) === 'pen');
  const z0 = await page.evaluate(() => window.__ps.view.view.zoom);
  await page.keyboard.press('+');
  const z1 = await page.evaluate(() => window.__ps.view.view.zoom);
  check('+ zooms in by an integer step', Number.isInteger(z1) && z1 > z0 && z1 <= 64, `${z0}->${z1}`);
  await page.keyboard.press('-');
  check('- zooms back out', (await page.evaluate(() => window.__ps.view.view.zoom)) === z0);
  await page.keyboard.press('0');
  const f = await page.evaluate(() => window.__ps.view.view);
  check('0 refits', f.zoom === z0 && f.panX === info.panX && f.panY === info.panY);

  // wheel zoom at cursor keeps integer zoom
  await page.evaluate(() => {
    const ws = document.getElementById('workspace'), r = ws.getBoundingClientRect();
    ws.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: r.left + r.width / 2 + 100, clientY: r.top + r.height / 2, bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(50);
  const zw = await page.evaluate(() => window.__ps.view.view.zoom);
  check('wheel up zooms in (integer)', Number.isInteger(zw) && zw > z0, `zoom=${zw}`);
  await page.keyboard.press('0');

  // locked layer reports a blocked action and draws nothing
  await page.evaluate(() => { window.__ps.doc.layers[0].locked = true; window.__actions.length = 0; });
  await page.keyboard.press('Control+z'); // undo the stroke so we can see a clean layer
  await penStroke(page, [[3, 3], [5, 5]]);
  check('locked layer: no pixels, blocked:locked action',
    (await count(page)) === 0 && (await page.evaluate(() => window.__actions.includes('blocked:locked'))));
  await page.evaluate(() => { window.__ps.doc.layers[0].locked = false; });

  // selection: M drag selects, Escape clears
  await page.keyboard.press('Control+y');
  await page.keyboard.press('m');
  await penStroke(page, [[5, 7], [27, 14]]);
  const sel = await page.evaluate(() => window.__ps.view.selection);
  check('select tool sets view.selection', !!sel && sel.w > 1, JSON.stringify(sel));
  await page.keyboard.press('Escape');
  check('Escape clears selection', (await page.evaluate(() => window.__ps.view.selection)) === null);
  await page.keyboard.press('b');


  // ---- fix round 1 ----
  await page.keyboard.press('b');
  await reset(page);
  await pen(page, 'pointerdown', [10, 10]); await pen(page, 'pointerup', [10, 10]);
  check('single tap paints exactly 1 pixel at the tap', (await count(page)) === 1 && (await px(page, 10, 10)));
  await reset(page);
  await pen(page, 'pointerdown', [4, 20]);
  for (let x = 5; x <= 20; x++) await pen(page, 'pointermove', [x, 20]);
  await pen(page, 'pointerup', [20, 20]);
  check('stroke includes the lift-point pixel', await px(page, 20, 20));
  await reset(page);
  await pen(page, 'pointerdown', [5, 5]); await pen(page, 'pointermove', [9, 5]); await pen(page, 'pointercancel', [9, 5]);
  check('pointercancel leaves 0 pixels and no undo', (await count(page)) === 0 && !(await page.evaluate(() => window.__ps.history.canUndo)));
  await pen(page, 'pointerdown', [5, 5]); await pen(page, 'pointerup', [5, 5]);
  check('pen works after a cancel', await px(page, 5, 5));
  await reset(page);
  await pen(page, 'pointerdown', [3, 3]); await pen(page, 'pointerup', [3, 3]);
  await pen(page, 'pointerdown', [8, 8]); await pen(page, 'pointermove', [12, 8]);
  await page.keyboard.press('Control+z');
  await pen(page, 'pointerup', [12, 8]);
  check('Ctrl+Z during a stroke does nothing', (await page.evaluate(() => window.__ps.history.undoStack.length)) === 2 && (await px(page, 3, 3)) && (await px(page, 12, 8)));
  await reset(page);
  await page.evaluate(() => window.__ps.view.zoomAt(20, 0, 0));
  await wheel(page, -100);
  check('one wheel notch at zoom 20 -> 25', (await zoomOf(page)) === 25, `zoom=${await zoomOf(page)}`);
  await page.evaluate(() => window.__ps.view.zoomAt(20, 0, 0));
  await page.waitForTimeout(350);
  await wheel(page, -8, 10);
  check('10 tiny wheel deltas = exactly one step', (await zoomOf(page)) === 25, `zoom=${await zoomOf(page)}`);
  await page.evaluate(() => window.__ps.view.zoomAt(20, 0, 0));
  await page.waitForTimeout(350);
  await wheel(page, -3, 1, 1);
  check('deltaMode lines (-3 lines = 48) is below one step', (await zoomOf(page)) === 20, `zoom=${await zoomOf(page)}`);
  await page.waitForTimeout(350);
  await wheel(page, -6, 1, 1);
  check('deltaMode lines (-6 lines = 96) is one step', (await zoomOf(page)) === 25, `zoom=${await zoomOf(page)}`);
  await reset(page);
  await pen(page, 'pointerdown', [5, 5]); await pen(page, 'pointermove', [9, 5]); await pen(page, 'lostpointercapture', [9, 5]);
  check('lostpointercapture cancels the stroke', (await count(page)) === 0);
  await pen(page, 'pointerdown', [6, 6]); await pen(page, 'pointerup', [6, 6]);
  check('pen works after lostpointercapture', await px(page, 6, 6));
  await page.evaluate(() => { window.__actions.length = 0; });
  await page.keyboard.press('e');
  check('ps-action fires once per tool key', (await page.evaluate(() => window.__actions.filter((a) => a === 'tool:eraser').length)) === 1);
  await page.keyboard.press('b');
  await page.evaluate(() => { window.__actions.length = 0; });
  await page.keyboard.press('h');
  check('ps-action fires once for mirror', (await page.evaluate(() => window.__actions.filter((a) => a === 'mirror').length)) === 1);
  await page.keyboard.press('h');

  check('no console/page errors', errors.length === 0, errors.join(' | '));
  if (errors.length) console.log(errors.join('\n'));
  await browser.close();
}

try {
  await run('chromium 1366x768', chromium, { viewport: { width: 1366, height: 768 } }, '7a-chromium.png');
  await run('webkit iPad Pro 11 landscape', webkit, { ...devices['iPad Pro 11 landscape'] }, '7a-webkit.png');
} catch (e) {
  console.error(e);
  failures++;
} finally {
  await server.close();
}
console.log(failures ? `FAILED (${failures})` : 'ALL OK');
process.exit(failures ? 1 : 0);
