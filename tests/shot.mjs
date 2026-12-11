// Headless screenshot + scripted assertions for the editor core (7a) and chrome (7b).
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

async function run(name, launcher, contextOpts, file, tag) {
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

  await chrome7b(page, tag, errors);

  check('no console/page errors', errors.length === 0, errors.join(' | '));
  if (errors.length) console.log(errors.join('\n'));
  await browser.close();
}

const swatch = (page, i) => page.locator('.strip .sw').nth(i).click();
const layerCount = (page) => page.evaluate(() => window.__ps.doc.layers.length);
// canvas on-screen rect vs the workspace area not covered by the drawer/sheet: per axis the canvas must
// lie inside it, or (when bigger) cover it.
async function expectInside(page, label) {
  const r = await page.evaluate(() => {
    const ws = document.getElementById('workspace').getBoundingClientRect();
    const d = document.getElementById('drawer');
    const v = window.__ps.view.view, doc = window.__ps.doc;
    const open = d.classList.contains('open');
    const dr = d.getBoundingClientRect();
    const portrait = matchMedia('(orientation: portrait)').matches;
    const vis = { l: ws.left, t: ws.top, r: ws.right, b: ws.bottom };
    if (open) { if (portrait) vis.b = Math.min(vis.b, dr.top); else vis.r = Math.min(vis.r, dr.left); }
    const c = { l: ws.left + v.panX, t: ws.top + v.panY, r: ws.left + v.panX + doc.w * v.zoom, b: ws.top + v.panY + doc.h * v.zoom };
    const axis = (cl, cr, vl, vr) => (cl >= vl - 1 && cr <= vr + 1) || (cl <= vl + 1 && cr >= vr - 1);
    return { ok: axis(c.l, c.r, vis.l, vis.r) && axis(c.t, c.b, vis.t, vis.b), c, vis, open, portrait };
  });
  check(label, r.ok && r.open, JSON.stringify(r));
}
const shot = (page, name) => page.screenshot({ path: path.join(OUT, name) });

// Task 7b: editor chrome. Scripted checks + screenshots.
async function chrome7b(page, tag, errors) {
  console.log('  -- 7b chrome');
  await page.keyboard.press('Escape');
  await reset(page);
  await page.evaluate(() => { window.__ps.doc.layers.length = 1; window.__ps.doc.active = 0; });
  check('toolbar has 7 tiles', (await page.locator('#toolbar .tile').count()) === 7);
  check('touch targets >= 44px (top bar, tiles, +, ramp steps, swatches)', await page.evaluate(() => [...document.querySelectorAll('#topbar .tbtn, #toolbar .tile, .plus, .pot .step, .strip .sw, .ibtn')].every((b) => { const r = b.getBoundingClientRect(); return r.width >= 44 && r.height >= 44; })));
  await page.locator('[data-tool="fill"]').click();
  check('tapping the ถังสี tile selects fill', (await page.evaluate(() => window.__ps.tool)) === 'fill');
  check('fill tile is marked active', await page.locator('[data-tool="fill"].active').count() === 1);
  await page.locator('[data-tool="pen"]').click();
  check('pen tile active again', await page.locator('[data-tool="pen"].active').count() === 1);
  await page.keyboard.press('e');
  check('keyboard E updates the toolbar', await page.locator('[data-tool="eraser"].active').count() === 1);
  await page.keyboard.press('b');
  await page.locator('[data-tool="mirror"]').click();
  check('mirror tile toggles state', await page.evaluate(() => window.__ps.state.mirror === true));
  await page.locator('[data-tool="mirror"]').click();

  // three coloured strokes via palette swatches
  const startUndo = await page.evaluate(() => window.__ps.history.undoStack.length);
  await swatch(page, 14);
  const c1 = await page.evaluate(() => window.__ps.state.color);
  await penStroke(page, [[5, 20], [9, 14], [13, 20], [17, 14], [21, 20]]);
  await swatch(page, 23);
  const c2 = await page.evaluate(() => window.__ps.state.color);
  await penStroke(page, [[4, 9], [10, 9], [16, 7], [24, 9]]);
  await swatch(page, 34);
  await penStroke(page, [[6, 26], [12, 26], [18, 26], [26, 26]]);
  check('swatch tap changes the colour', c1 !== c2);
  check('three strokes = three undo steps', (await page.evaluate(() => window.__ps.history.undoStack.length)) === startUndo + 3);
  const potHex = await page.evaluate(() => getComputedStyle(document.querySelector('.pot-swatch')).backgroundColor);
  const potCur = await page.evaluate(() => document.querySelectorAll('.pot-ramp .step.current').length);
  check('paint pot shows 5 steps and marks the current one', (await page.locator('.pot-ramp .step').count()) === 5 && potCur === 1, potHex);
  const cBefore = await page.evaluate(() => window.__ps.state.color);
  await page.locator('.pot-ramp .step').nth(3).click();
  const c3 = await page.evaluate(() => window.__ps.state.color);
  check('tapping a ramp step picks that shade', c3 !== cBefore && (await page.locator('.pot-ramp .step.current').count()) === 1 && (await page.locator('.pot-ramp .step').nth(3).getAttribute('class')).includes('current'));
  await swatch(page, 34);
  await page.waitForTimeout(250);
  await page.locator('#workspace').hover({ position: { x: 5, y: 5 } });
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.evaluate(() => document.querySelector('.toast')?.remove());
  await shot(page, `7b-editor-${tag}.png`);

  // custom colour
  await page.evaluate(() => { localStorage.removeItem('ps.customColors'); });
  await page.evaluate(() => { const i = document.querySelector('.color-input'); i.value = '#3366cc'; i.dispatchEvent(new Event('change', { bubbles: true })); });
  check('custom colour lands in สีของฉัน and is saved', (await page.locator('.grp.mine .sw').count()) === 1 && (await page.evaluate(() => localStorage.getItem('ps.customColors'))) === '["#3366cc"]');
  check('custom colour became the current colour', (await page.evaluate(() => window.__ps.state.color)) === (0xff000000 | (0xcc << 16) | (0x66 << 8) | 0x33) >>> 0);
  await swatch(page, 34);

  // layers
  await page.locator('#btn-layers').click();
  await page.waitForTimeout(250);
  check('layers drawer opens', await page.locator('#drawer.open').count() === 1);
  await page.waitForTimeout(250);
  await expectInside(page, 'canvas inside visible area with drawer open (1 layer)');
  check('one layer row, delete disabled', (await page.locator('.layer-row').count()) === 1 && (await page.locator('.lbtn.del').isDisabled()));
  await page.locator('.lbtn.add').click();
  check('add layer -> 2 layers, new one active', (await layerCount(page)) === 2 && (await page.evaluate(() => window.__ps.doc.active)) === 1);
  await page.locator('#btn-undo').click();
  check('undo removes the added layer', (await layerCount(page)) === 1);
  await page.locator('#btn-redo').click();
  check('redo brings it back', (await layerCount(page)) === 2);
  check('layer list has 2 rows, top row = active', (await page.locator('.layer-row').count()) === 2 && (await page.locator('.layer-row').first().getAttribute('class')).includes('active'));
  await swatch(page, 23);
  await penStroke(page, [[8, 4], [14, 4], [20, 5], [26, 4]]);
  const undoBefore = await page.evaluate(() => window.__ps.history.undoStack.length);
  await page.evaluate(() => {
    const s = document.querySelector('.opacity');
    for (const v of ['90', '70', '50']) { s.value = v; s.dispatchEvent(new Event('input', { bubbles: true })); }
    s.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const opAfter = await page.evaluate(() => ({ o: window.__ps.doc.layers[1].opacity, n: window.__ps.history.undoStack.length }));
  check('opacity slider = exactly one undo step', opAfter.n === undoBefore + 1 && Math.abs(opAfter.o - 0.5) < 1e-9, JSON.stringify(opAfter));
  await page.locator('#btn-undo').click();
  check('undo restores opacity', (await page.evaluate(() => window.__ps.doc.layers[1].opacity)) === 1);
  await page.locator('#btn-redo').click();
  // eye / lock
  const L1 = (page, key) => page.evaluate((k) => window.__ps.doc.layers[1][k], key);
  await page.locator('.layer-row').first().locator('.eye').click();
  check('eye hides the layer', (await L1(page, 'visible')) === false);
  await page.locator('#btn-undo').click();
  check('undo of eye shows the layer again', (await L1(page, 'visible')) === true);
  await page.locator('#btn-redo').click();
  check('redo hides it again', (await L1(page, 'visible')) === false);
  await penStroke(page, [[3, 3], [6, 3]]);
  check('blocked on hidden layer shows a toast', (await page.locator('.toast').count()) === 1, await page.locator('.toast').first().textContent());
  await page.locator('.layer-row').first().locator('.eye').click();
  check('eye shows it again', (await page.evaluate(() => window.__ps.doc.layers[1].visible)) === true);
  // rename inline
  await page.locator('.layer-row').first().locator('.lname').click();
  await page.locator('.name-edit').fill('หมวก');
  await page.keyboard.press('Enter');
  check('inline rename works', (await L1(page, 'name')) === 'หมวก');
  await page.locator('#btn-undo').click();
  check('undo of layer rename restores the old name', (await L1(page, 'name')) === 'เลเยอร์ 2');
  await page.locator('#btn-redo').click();
  check('redo renames again', (await L1(page, 'name')) === 'หมวก');
  // lock
  await page.locator('.layer-row').first().locator('.lock').click();
  check('lock locks the layer', (await L1(page, 'locked')) === true);
  await page.locator('#btn-undo').click();
  check('undo of lock unlocks', (await L1(page, 'locked')) === false);
  await page.locator('.layer-row').nth(1).click();
  check('tapping a row switches the active layer', (await page.evaluate(() => window.__ps.doc.active)) === 0);
  await page.locator('.layer-row').first().click();
  check('up disabled on top layer', await page.locator('.lbtn.up').isDisabled());
  await page.locator('.lbtn.down').click();
  check('down moves the layer', (await page.evaluate(() => window.__ps.doc.layers[0].name)) === 'หมวก');
  await page.locator('#btn-undo').click();
  check('undo of down moves it back', (await page.evaluate(() => window.__ps.doc.layers[1].name)) === 'หมวก');
  await page.locator('.lbtn.down').click();
  await page.locator('#btn-undo').click();
  // up (select the lower layer first)
  await page.locator('.layer-row').nth(1).click();
  await page.locator('.lbtn.up').click();
  check('up moves the layer', (await page.evaluate(() => window.__ps.doc.layers[1].name)) === 'เลเยอร์ 1');
  await page.locator('#btn-undo').click();
  check('undo of up moves it back', (await page.evaluate(() => window.__ps.doc.layers[0].name)) === 'เลเยอร์ 1');
  // delete: add a third layer, delete it, undo
  await page.locator('.lbtn.add').click();
  check('3 layers', (await layerCount(page)) === 3);
  await page.locator('.lbtn.del').click();
  check('delete removes the layer', (await layerCount(page)) === 2);
  await page.locator('#btn-undo').click();
  check('undo of delete brings the layer back', (await layerCount(page)) === 3);
  await page.locator('#btn-undo').click();
  check('undo of add leaves 2 layers', (await layerCount(page)) === 2);
  await page.locator('.layer-row').first().click();
  await expectInside(page, 'landscape/auto-fit canvas inside visible area (2 layers)');
  await page.waitForTimeout(150);
  await page.evaluate(() => { document.querySelector('.toast')?.remove(); });
  if (tag === 'webkit') await shot(page, '7b-layers-webkit.png');
  await page.locator('#btn-layers').click();
  await page.waitForTimeout(250);
  check('layers drawer closes', await page.locator('#drawer.open').count() === 0);
  // manual (not auto-fit) view: opening the drawer pans the canvas into the visible area
  await page.evaluate(() => { const ws = document.getElementById('workspace'); window.__ps.view.zoomAt(30, ws.clientWidth - 40, ws.clientHeight - 40); });
  await page.locator('#btn-layers').click();
  await page.waitForTimeout(250);
  await expectInside(page, 'manual zoom: canvas brought into the visible area');
  await page.locator('#btn-layers').click();
  await page.waitForTimeout(250);
  await page.evaluate(() => window.__ps.view.fit());
  const fitAgain = await page.evaluate(() => window.__ps.view.inset);
  check('closing the drawer clears the inset', fitAgain.right === 0 && fitAgain.bottom === 0);

  // menu
  await page.locator('#btn-menu').click();
  check('menu opens', await page.locator('.menu-pop').count() === 1);
  await page.locator('.row-toggle').first().click();
  check('pixel grid toggle persists', (await page.evaluate(() => JSON.parse(localStorage.getItem('ps.settings')).pixelGrid)) === false && (await page.evaluate(() => window.__ps.view.showGrid)) === false);
  await page.locator('.row-toggle').first().click();
  await page.locator('[data-tile="8"]').click();
  check('tile grid 8x8 applies', (await page.evaluate(() => window.__ps.view.tileGrid)) === 8);
  await page.locator('[data-tile="0"]').click();
  await page.evaluate(() => { const s = document.querySelector('.stab'); s.value = '6'; s.dispatchEvent(new Event('input', { bubbles: true })); });
  check('stabilizer slider updates settings', (await page.evaluate(() => window.__ps.settings.stabilizer)) === 6);
  await page.evaluate(() => { const s = document.querySelector('.stab'); s.value = '3'; s.dispatchEvent(new Event('input', { bubbles: true })); });
  check('export/backup shown disabled', (await page.locator('.menu-pop .row-btn:disabled').count()) === 2);
  if (tag === 'webkit') await shot(page, '7b-menu-webkit.png');
  await page.keyboard.press('Escape');
  check('Escape closes the menu', await page.locator('.menu-pop').count() === 0);

  // shapes popover
  await page.locator('[data-tool="shapes"]').click();
  check('shapes tile opens popover and selects a shape tool', (await page.locator('.shapes-pop').count()) === 1 && ['line', 'rect', 'ellipse'].includes(await page.evaluate(() => window.__ps.tool)));
  await page.locator('[data-shape="ellipse"]').click();
  check('choosing วงรี sets the tool and the tile icon', (await page.evaluate(() => window.__ps.tool)) === 'ellipse');
  await page.locator('[data-tool="shapes"]').click();
  await page.locator('[data-filled="true"]').click();
  check('ทึบ sets ctx.filled', (await page.evaluate(() => window.__ps.state.filled)) === true);
  if (tag === 'webkit') await shot(page, '7b-shapes-webkit.png');
  await page.keyboard.press('Escape');
  await page.keyboard.press('b');
  await page.evaluate(() => { window.__ps.state.filled = false; });

  if (tag === 'chromium') {
    await page.evaluate(async () => {
      const m = await import('/js/ui/icons.js');
      const d = document.createElement('div');
      d.id = 'sheet';
      d.style.cssText = 'position:fixed;left:0;top:0;width:640px;height:256px;background:#20241b;color:#ebe6cc;display:grid;grid-template-columns:repeat(8,64px);z-index:999';
      for (const n of m.ICON_NAMES) {
        const c = document.createElement('div');
        c.style.cssText = 'width:64px;height:64px;display:grid;place-items:center';
        const i = m.icon(n); i.setAttribute('width', 48); i.setAttribute('height', 48);
        c.appendChild(i); d.appendChild(c);
      }
      document.body.appendChild(d);
    });
    await page.locator('#sheet').screenshot({ path: path.join(OUT, '7b-icons.png') });
    await page.evaluate(() => document.getElementById('sheet').remove());
  }
}

// Portrait iPad Pro 11: toolbar left, drawer = bottom sheet.
async function portrait() {
  console.log('== webkit iPad Pro 11 portrait');
  const browser = await webkit.launch({ headless: true });
  const ctx = await browser.newContext({ ...devices['iPad Pro 11'] });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(`${base}/?test=1`);
  await page.waitForFunction(() => window.__ps, null, { timeout: 5000 });
  await swatch(page, 14);
  await penStroke(page, [[5, 20], [9, 14], [13, 20], [17, 14], [21, 20]]);
  await swatch(page, 23);
  await penStroke(page, [[4, 9], [10, 9], [16, 7], [24, 9]]);
  await page.locator('#btn-layers').click();
  await page.locator('.lbtn.add').click();
  await page.waitForTimeout(300);
  await expectInside(page, 'portrait: canvas inside the area above the sheet');
  const sheet = await page.evaluate(() => { const r = document.getElementById('drawer').getBoundingClientRect(); return { h: r.height, vh: innerHeight }; });
  check('portrait sheet is content-sized (< 50%)', sheet.h < sheet.vh * 0.5 - 20, JSON.stringify(sheet));
  const vp = await page.evaluate(() => ({ w: innerWidth, h: innerHeight, sw: document.documentElement.scrollWidth }));
  check('portrait viewport is portrait, no horizontal overflow', vp.h > vp.w && vp.sw <= vp.w, JSON.stringify(vp));
  await shot(page, '7b-portrait-webkit.png');
  check('portrait: no console errors', errors.length === 0, errors.join(' | '));
  await browser.close();
}

try {
  await run('chromium 1366x768', chromium, { viewport: { width: 1366, height: 768 } }, '7a-chromium.png', 'chromium');
  await run('webkit iPad Pro 11 landscape', webkit, { ...devices['iPad Pro 11 landscape'] }, '7a-webkit.png', 'webkit');
  await portrait();
} catch (e) {
  console.error(e);
  failures++;
} finally {
  await server.close();
}
console.log(failures ? `FAILED (${failures})` : 'ALL OK');
process.exit(failures ? 1 : 0);
