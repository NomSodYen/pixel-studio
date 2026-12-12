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
  await page.waitForTimeout(350); // taps within 300 ms of pen activity are palm, not undo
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
  await ctx.addInitScript(() => { try { localStorage.setItem('ps.onboarded', '1'); } catch { /* ignore */ } });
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
  await page.evaluate(() => window.__ps.newProject({ w: 32, h: 32, name: 'test' }));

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
  check('doc centered', Math.abs(cx - info.ww / 2) <= 1 && Math.abs(cy - (info.wh - 60) / 2) <= 1); // 60 px under the canvas stay free for the selection bar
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
  check('export/backup/restore rows are live (Task 8)', (await page.locator('.menu-pop .row-btn:disabled').count()) === 0 && (await page.locator('.menu-pop .row-btn').count()) === 5);
  // menu item "พอดีจอ" = the 0 key
  const fitView = await page.evaluate(() => JSON.stringify(window.__ps.view.view));
  await page.evaluate(() => { window.__ps.view.zoomAt(window.__ps.view.view.zoom + 3, 100, 100); });
  check('zoomed away from the fit view', (await page.evaluate(() => JSON.stringify(window.__ps.view.view))) !== fitView);
  await page.locator('#menu-fit').click();
  check('menu พอดีจอ restores the fit view like the 0 key', (await page.evaluate(() => JSON.stringify(window.__ps.view.view))) === fitView);
  await page.locator('#btn-menu').click();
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
      d.style.cssText = 'position:fixed;left:0;top:0;width:640px;height:320px;background:#20241b;color:#ebe6cc;display:grid;grid-template-columns:repeat(8,64px);z-index:999';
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
  await ctx.addInitScript(() => { try { localStorage.setItem('ps.onboarded', '1'); } catch { /* ignore */ } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(`${base}/?test=1`);
  await page.waitForFunction(() => window.__ps, null, { timeout: 5000 });
  await page.evaluate(() => window.__ps.newProject({ w: 32, h: 32, name: 'test' }));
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


// ---------- Task 7c: home, new canvas, onboarding, sounds, autosave, storage failure ----------
const BANNER = 'บันทึกในเครื่องไม่ได้ (โหมดส่วนตัวหรือพื้นที่เต็ม) — งานจะหายเมื่อปิดแอป กด "สำรองงาน" เพื่อเก็บเป็นไฟล์';
const layerPixels = (page) => page.evaluate(() => {
  const d = window.__ps.doc;
  return { w: d.w, h: d.h, n: d.layers[0].img.data.reduce((n, c) => n + ((c >>> 24) !== 0 ? 1 : 0), 0), sum: d.layers[0].img.data.reduce((a, c) => (a + c) >>> 0, 0) };
});
const savedPixels = (page, name) => page.evaluate(async (name) => {
  const list = await window.__ps.store.listProjects();
  const p = list.find((x) => x.name === name);
  if (!p) return null;
  const d = await window.__ps.store.loadProject(p.id);
  return { w: d.w, h: d.h, n: d.layers[0].img.data.reduce((n, c) => n + ((c >>> 24) !== 0 ? 1 : 0), 0), sum: d.layers[0].img.data.reduce((a, c) => (a + c) >>> 0, 0), thumb: !!p.thumb };
}, name);
const cardNames = (page) => page.locator('.card .card-name').allTextContents();
async function newViaSheet(page, { preset, name } = {}) {
  await page.locator('#btn-new').click();
  if (preset) await page.locator(`.preset[data-size="${preset}"]`).click();
  if (name) await page.locator('.modal .name-row .field').fill(name);
  await page.locator('.mbtn.primary').click();
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
}

async function sevenC(label, launcher, contextOpts, tag) {
  console.log(`== 7c ${label}`);
  const browser = await launcher.launch({ headless: true });
  const ctx = await browser.newContext(contextOpts);
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('dialog', (d) => { errors.push('native dialog: ' + d.message()); d.dismiss(); });

  await page.goto(`${base}/?test=1`);
  await page.waitForFunction(() => window.__ps, null, { timeout: 8000 });
  check('startup shows Home', (await page.evaluate(() => document.body.dataset.screen)) === 'home' && await page.locator('#home').isVisible());
  check('editor chrome hidden on Home', !(await page.locator('#toolbar').isVisible()) && !(await page.locator('#workspace').isVisible()));
  check('Home header is "Pixel Studio"', (await page.locator('.home-title').textContent()) === 'Pixel Studio');
  check('empty state copy', (await page.locator('.home-empty').textContent()) === 'ยังไม่มีงาน แตะ งานใหม่ เพื่อเริ่มวาดชิ้นแรก' && await page.locator('.home-empty').isVisible());
  check('no storage banner when storage works', (await page.locator('#banner:not([hidden])').count()) === 0);
  if (tag === 'webkit') await shot(page, '7c-home-empty-webkit.png');

  // new canvas sheet
  await page.locator('#btn-new').click();
  check('new sheet opens as in-app modal', (await page.locator('#overlay .modal').count()) === 1 && await page.locator('#overlay').isVisible());
  check('presets 16/32/64/128, 32 selected by default',
    (await page.locator('.preset').count()) === 4 && (await page.locator('.preset[aria-pressed="true"]').getAttribute('data-size')) === '32');
  check('default name is "งานใหม่ 1"', (await page.locator('.modal .name-row .field').inputValue()) === 'งานใหม่ 1');
  check('size inputs hold 32 x 32', (await page.locator('.num-field').nth(0).inputValue()) === '32' && (await page.locator('.num-field').nth(1).inputValue()) === '32');
  await page.locator('.num-field').nth(0).fill('300');
  check('300 is rejected with the Thai message and สร้าง disabled',
    (await page.locator('.field-error').isVisible()) && (await page.locator('.field-error').textContent()) === 'ขนาดต้องอยู่ระหว่าง 1 ถึง 256' && (await page.locator('.mbtn.primary').isDisabled()));
  await page.locator('.num-field').nth(0).fill('0');
  check('0 is rejected', await page.locator('.field-error').isVisible());
  await page.locator('.num-field').nth(0).fill('');
  check('empty is rejected', await page.locator('.field-error').isVisible());
  await page.locator('.num-field').nth(0).fill('48');
  await page.locator('.num-field').nth(1).fill('24');
  check('custom 48x24 is accepted, no preset marked', !(await page.locator('.field-error').isVisible()) && (await page.locator('.preset[aria-pressed="true"]').count()) === 0 && !(await page.locator('.mbtn.primary').isDisabled()));
  await page.locator('.preset[data-size="32"]').click();
  check('tapping a preset fills both inputs', (await page.locator('.num-field').nth(0).inputValue()) === '32' && (await page.locator('.num-field').nth(1).inputValue()) === '32');
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  if (tag === 'webkit') await shot(page, '7c-new-sheet-webkit.png');
  await page.keyboard.press('Escape');
  check('Escape closes the sheet', (await page.locator('#overlay .modal').count()) === 0);

  // create -> editor, onboarding on first run
  await newViaSheet(page);
  check('สร้าง opens the editor at 32x32 named "งานใหม่ 1"',
    (await page.evaluate(() => `${window.__ps.doc.w}x${window.__ps.doc.h}:${window.__ps.doc.name}`)) === '32x32:งานใหม่ 1' && await page.locator('#toolbar').isVisible() && (await page.locator('.proj-name').textContent()) === 'งานใหม่ 1');
  check('first run: onboarding shown over the editor', await page.locator('#onboard .ob-card').isVisible());
  await page.waitForTimeout(500);
  check('onboarding card 1 copy', (await page.locator('.ob-text').textContent()) === 'ใช้ปากกาวาด — แตะหรือลากบนผ้าใบ');
  if (tag === 'webkit') await shot(page, '7c-onboarding-webkit.png');
  await page.locator('.obtn.go').click();
  check('card 2 copy', (await page.locator('.ob-text').textContent()) === 'นิ้วเดียวเลื่อน สองนิ้วซูม');
  await page.locator('.obtn.go').click();
  check('card 3 copy + button เริ่มวาด', (await page.locator('.ob-text').textContent()) === 'แตะสองนิ้ว = ย้อนกลับ · แตะสามนิ้ว = ทำซ้ำ' && (await page.locator('.obtn.go').textContent()) === 'เริ่มวาด');
  await page.locator('.obtn.go').click();
  check('เริ่มวาด closes it and remembers', (await page.locator('#onboard').count()) === 0 && (await page.evaluate(() => localStorage.getItem('ps.onboarded'))) === '1');
  await page.locator('#btn-menu').click();
  await page.locator('.menu-pop .row-btn', { hasText: 'ดูวิธีใช้อีกครั้ง' }).click();
  check('menu ดูวิธีใช้อีกครั้ง reopens the guide', await page.locator('#onboard .ob-card').isVisible());
  await page.locator('.obtn.plain').click();
  check('ข้าม skips it', (await page.locator('#onboard').count()) === 0);

  // sounds
  await page.evaluate(() => { window.__ps.sound.played.length = 0; });
  await page.locator('[data-tool="eraser"]').click();
  await page.keyboard.press('Control+z');
  await swatch(page, 3);
  check('sounds fire: tick (tool), click (colour)', await page.evaluate(() => window.__ps.sound.played.includes('tick') && window.__ps.sound.played.includes('click')), await page.evaluate(() => window.__ps.sound.played.join(',')));
  await page.locator('[data-tool="pen"]').click();
  await penStroke(page, [[4, 4], [12, 8]]);
  await page.locator('#btn-undo').click();
  await page.locator('#btn-redo').click();
  check('sound pop on undo/redo', await page.evaluate(() => window.__ps.sound.played.filter((n) => n === 'pop').length >= 2));
  await page.evaluate(() => { window.__ps.settings.sound = false; window.__ps.sound.played.length = 0; });
  await page.locator('[data-tool="eraser"]').click();
  check('menu เสียง off mutes them', (await page.evaluate(() => window.__ps.sound.played.length)) === 0);
  await page.evaluate(() => { window.__ps.settings.sound = true; });
  await page.locator('[data-tool="pen"]').click();

  // press feedback
  const pressed = await page.evaluate(async () => {
    const b = document.getElementById('btn-layers');
    b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 3, pointerType: 'pen' }));
    const during = b.classList.contains('pressed');
    b.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 3, pointerType: 'pen' }));
    const right = b.classList.contains('pressed');
    await new Promise((r) => setTimeout(r, 200));
    return { during, right, after: b.classList.contains('pressed') };
  });
  check('press feedback: .pressed on pointerdown, held >= 90 ms, then released', pressed.during && pressed.right && !pressed.after, JSON.stringify(pressed));

  // autosave -> reload -> same pixels (Review Focus 2)
  await reset(page);
  await swatch(page, 14);
  await penStroke(page, [[4, 4], [10, 9], [16, 6], [24, 12]]);
  const before = await layerPixels(page);
  await page.waitForTimeout(800);
  const saved = await savedPixels(page, 'งานใหม่ 1');
  check('autosave stored the drawing within 800 ms (+thumbnail)', !!saved && saved.n === before.n && saved.sum === before.sum && saved.thumb, JSON.stringify({ saved, before }));
  await page.reload();
  await page.waitForFunction(() => window.__ps, null, { timeout: 8000 });
  check('after reload the project card exists', (await cardNames(page)).includes('งานใหม่ 1'));
  const meta = await page.locator('.card .card-date').first().textContent();
  check('card shows Thai relative date', meta === 'เมื่อสักครู่', meta);
  check('card thumbnail is an image data URL', (await page.locator('.card .card-thumb').first().getAttribute('src')).startsWith('data:image/png'));
  await page.locator('.card-open').first().click();
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
  const after = await layerPixels(page);
  check('reopening shows the same pixels', after.n === before.n && after.sum === before.sum && after.n > 5, JSON.stringify({ before, after }));
  check('opened project starts with a fresh history (no undo)', !(await page.evaluate(() => window.__ps.history.canUndo)));
  // undo after reopen works on the new history, selection guard installed
  await penStroke(page, [[2, 28], [20, 28]]);
  await page.locator('#btn-undo').click();
  check('undo works on the reopened project', (await layerPixels(page)).sum === before.sum);
  check('undo guard installed on the new history', await page.evaluate(() => typeof window.__ps.history.beforeUndoRedo === 'function'));
  await page.locator('#btn-redo').click();
  await page.waitForTimeout(700);
  await page.locator('#btn-undo').click();
  await page.waitForTimeout(700);
  const afterUndo = await savedPixels(page, 'งานใหม่ 1');
  check('undo is autosaved too', afterUndo.sum === before.sum, JSON.stringify(afterUndo));
  // rename autosaves
  await page.locator('.proj-name').click();
  await page.locator('.proj-edit').fill('ลังไม้');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  check('rename (not undoable) is autosaved', (await savedPixels(page, 'ลังไม้')) !== null);

  // more projects: 16 and 64, drawn, leave without waiting (goHome must flush)
  await page.locator('#btn-home').click();
  await page.waitForFunction(() => document.body.dataset.screen === 'home');
  await newViaSheet(page, { preset: 16, name: 'ดาบ' });
  await swatch(page, 20);
  await penStroke(page, [[2, 2], [12, 12], [3, 12]]);
  const p16 = await layerPixels(page);
  await page.locator('#btn-home').click(); // immediately: no 400 ms wait
  await page.waitForFunction(() => document.body.dataset.screen === 'home');
  const s16 = await savedPixels(page, 'ดาบ');
  check('going home flushes the autosave immediately', !!s16 && s16.n === p16.n && s16.w === 16, JSON.stringify({ s16, p16 }));
  await newViaSheet(page, { preset: 64, name: 'ต้นไม้' });
  await swatch(page, 30);
  await penStroke(page, [[6, 50], [20, 20], [32, 8], [44, 20], [58, 50]]);
  await swatch(page, 8);
  await penStroke(page, [[10, 56], [54, 56]]);
  // the page loses focus (iPad app switch): flush without waiting for the debounce
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForTimeout(100);
  const s64 = await savedPixels(page, 'ต้นไม้');
  check('visibilitychange hidden flushes the autosave', !!s64 && s64.w === 64 && s64.n > 20, JSON.stringify(s64));
  await page.evaluate(() => { delete document.visibilityState; });
  await page.locator('#btn-home').click();
  await page.waitForFunction(() => document.body.dataset.screen === 'home');
  const names = await cardNames(page);
  check('three cards, newest first', names.length === 3 && names[0] === 'ต้นไม้' && names[2] === 'ลังไม้', names.join(','));
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.waitForTimeout(150);
  if (tag === 'webkit') await shot(page, '7c-home-cards-webkit.png');

  // card menu: rename, duplicate, delete
  const card = (n) => page.locator('.card', { has: page.locator('.card-name', { hasText: n }) });
  await card('ดาบ').locator('.card-more').click();
  check('card menu offers เปลี่ยนชื่อ, ทำสำเนา, ลบ', (await page.locator('.card-pop .pop-item').allTextContents()).join('|') === 'เปลี่ยนชื่อ|ทำสำเนา|ลบ');
  await page.locator('.card-pop .pop-item.rename').click();
  await page.locator('.modal .field').fill('ดาบเหล็ก');
  await page.locator('.mbtn.primary').click();
  await page.waitForFunction(() => [...document.querySelectorAll('.card-name')].some((n) => n.textContent === 'ดาบเหล็ก'));
  check('rename from Home works and persists', (await savedPixels(page, 'ดาบเหล็ก')) !== null);
  await card('ดาบเหล็ก').locator('.card-more').click();
  await page.locator('.card-pop .pop-item.dup').click();
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 4);
  const dupNames = await cardNames(page);
  check('duplicate adds "<ชื่อ> (สำเนา)"', dupNames.includes('ดาบเหล็ก (สำเนา)'), dupNames.join(','));
  const orig = await savedPixels(page, 'ดาบเหล็ก'), dup = await savedPixels(page, 'ดาบเหล็ก (สำเนา)');
  check('duplicate has its own id and the same pixels', !!dup && dup.sum === orig.sum && (await page.evaluate(async () => { const l = await window.__ps.store.listProjects(); return new Set(l.map((p) => p.id)).size === l.length; })));
  await card('ดาบเหล็ก (สำเนา)').locator('.card-more').click();
  await page.locator('.card-pop .pop-item.del').click();
  check('delete modal title uses the project name', (await page.locator('.modal-title').textContent()) === 'ลบ “ดาบเหล็ก (สำเนา)” ไหม');
  check('delete modal body copy', (await page.locator('.modal-body').textContent()) === 'ลบแล้วกู้คืนไม่ได้ ถ้ายังไม่ได้สำรองงาน กด สำรองงาน ก่อน');
  check('delete modal buttons ลบ / ไม่ลบ, safe one focused', (await page.locator('.modal-actions .mbtn').allTextContents()).join('|') === 'ลบ|ไม่ลบ' && (await page.evaluate(() => document.activeElement.textContent)) === 'ไม่ลบ');
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  if (tag === 'webkit') await shot(page, '7c-delete-modal-webkit.png');
  await page.locator('.mbtn.plain').click();
  check('ไม่ลบ keeps the project', (await page.locator('.card').count()) === 4);
  await card('ดาบเหล็ก (สำเนา)').locator('.card-more').click();
  await page.locator('.card-pop .pop-item.del').click();
  await page.locator('.mbtn.danger').click();
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 3);
  check('ลบ removes it from the list and the store', (await savedPixels(page, 'ดาบเหล็ก (สำเนา)')) === null);

  // layer ops are saved too (drawer, active layer in doc) and the drawer still fits after switching projects
  await card('ต้นไม้').locator('.card-open').click();
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
  await page.locator('#btn-layers').click();
  await page.locator('.lbtn.add').click();
  await page.waitForTimeout(700);
  const lc = await page.evaluate(async () => { const l = await window.__ps.store.listProjects(); const d = await window.__ps.store.loadProject(l.find((p) => p.name === 'ต้นไม้').id); return d.layers.length; });
  check('layer add is autosaved', lc === 2);
  await page.waitForTimeout(250);
  await expectInside(page, 'drawer open after switching project: canvas inside visible area');
  await page.locator('#btn-layers').click();
  check('home button label is accessible', (await page.locator('#btn-home').getAttribute('aria-label')) === 'หน้าแรก');

  check('7c: no console errors, no native dialogs', errors.length === 0, errors.join(' | '));
  await browser.close();
}

// storage failure: indexedDB.open throws -> banner + the editor works in memory (Review Focus 5)
async function noStorage(label, launcher, contextOpts, tag) {
  console.log(`== 7c no-storage ${label}`);
  const browser = await launcher.launch({ headless: true });
  const ctx = await browser.newContext(contextOpts);
  await ctx.addInitScript(() => {
    try { localStorage.setItem('ps.onboarded', '1'); } catch { /* ignore */ }
    IDBFactory.prototype.open = function () { throw new DOMException('blocked', 'SecurityError'); };
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/storage unavailable/.test(m.text())) errors.push('console: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(`${base}/?test=1`);
  await page.waitForFunction(() => window.__ps, null, { timeout: 8000 });
  check('storage failure: editor opens directly', (await page.evaluate(() => document.body.dataset.screen)) === 'editor' && await page.locator('#toolbar').isVisible());
  check('storage failure: banner text is exact and visible', (await page.locator('#banner .banner-text').textContent()) === BANNER && await page.locator('#banner').isVisible());
  check('storage failure: new 32x32 doc in memory', (await page.evaluate(() => `${window.__ps.doc.w}x${window.__ps.doc.h}`)) === '32x32' && (await page.evaluate(() => window.__ps.store)) === null);
  await penStroke(page, [[4, 4], [20, 10]]);
  check('storage failure: drawing still works', (await layerPixels(page)).n > 5);
  await page.waitForTimeout(600);
  check('storage failure: banner stays', await page.locator('#banner').isVisible());
  const rects = await page.evaluate(() => {
    const r = (e) => { const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; };
    const v = window.__ps.view.view, d = window.__ps.doc, ws = document.getElementById('workspace').getBoundingClientRect();
    return { banner: r(document.getElementById('banner')), ws: r(document.getElementById('workspace')),
      doc: { l: ws.left + v.panX, t: ws.top + v.panY, r: ws.left + v.panX + d.w * v.zoom, b: ws.top + v.panY + d.h * v.zoom } };
  });
  const hit = (a, b) => a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;
  check(`banner does not intersect the workspace/canvas (${tag})`, !hit(rects.banner, rects.ws) && !hit(rects.banner, rects.doc), JSON.stringify(rects));
  await page.locator('#btn-home').click();
  check('storage failure: home button warns instead of losing the work', (await page.locator('.toast').count()) === 1 && (await page.evaluate(() => document.body.dataset.screen)) === 'editor');
  await page.evaluate(() => document.querySelector('.toast')?.remove());
  if (tag === 'webkit') await shot(page, '7c-banner-webkit.png');
  check('storage failure: no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();

  // quota error on a later save shows the same banner
  const b2 = await launcher.launch({ headless: true });
  const c2 = await b2.newContext(contextOpts);
  await c2.addInitScript(() => { try { localStorage.setItem('ps.onboarded', '1'); } catch { /* ignore */ } });
  const p2 = await c2.newPage();
  await p2.goto(`${base}/?test=1`);
  await p2.waitForFunction(() => window.__ps, null, { timeout: 8000 });
  await p2.evaluate(() => window.__ps.newProject({ w: 16, h: 16, name: 'q' }));
  await p2.waitForTimeout(500);
  check('quota: no banner while saves work', (await p2.locator('#banner:not([hidden])').count()) === 0);
  await p2.evaluate(() => { window.__ps.store.saveProject = async () => { const e = new Error('full'); e.kind = 'quota'; throw e; }; });
  await penStroke(p2, [[3, 3], [9, 9]]);
  await p2.waitForTimeout(700);
  check('quota error on a later save shows the banner', (await p2.locator('#banner').isVisible()) && (await p2.locator('#banner .banner-text').textContent()) === BANNER);
  // failed flush: Home must not drop the doc (finding 2)
  await p2.evaluate(() => { window.__ps.store.saveProject = async () => { const e = new Error('full'); e.kind = 'quota'; throw e; }; });
  const keep = await layerPixels(p2);
  await p2.locator('#btn-home').click();
  await p2.waitForSelector('.modal');
  check('failed save + Home: leave-confirm modal appears', (await p2.locator('.modal-title').textContent()) === 'ยังบันทึกไม่ได้ — ออกเลยไหม?' && (await p2.locator('.modal-body').textContent()) === 'งานที่ยังไม่บันทึกจะหายไป' && (await p2.locator('.modal-actions .mbtn').allTextContents()).join('|') === 'ออกเลย|อยู่ต่อ');
  check('อยู่ต่อ is the default focus', (await p2.evaluate(() => document.activeElement.textContent)) === 'อยู่ต่อ');
  await p2.locator('.mbtn.plain').click();
  await p2.waitForTimeout(100);
  const kept = await layerPixels(p2);
  check('อยู่ต่อ keeps the editor and the doc', (await p2.evaluate(() => document.body.dataset.screen)) === 'editor' && kept.sum === keep.sum && kept.n === keep.n && kept.n > 0);
  await penStroke(p2, [[2, 12], [12, 12]]);
  check('drawing still works after อยู่ต่อ', (await layerPixels(p2)).n > kept.n);
  await p2.locator('#btn-home').click();
  await p2.waitForSelector('.modal');
  await p2.locator('.mbtn.danger').click();
  await p2.waitForFunction(() => document.body.dataset.screen === 'home');
  check('ออกเลย leaves for Home', true);
  await b2.close();
}

// Task 6: character editor. Strip touch targets, strip inside the viewport, integer zoom, image docs unchanged.
async function charShots(label, launcher, contextOpts, file, tag) {
  console.log(`== char ${label}`);
  const browser = await launcher.launch({ headless: true });
  const ctx = await browser.newContext(contextOpts);
  await ctx.addInitScript(() => { try { localStorage.setItem('ps.onboarded', '1'); } catch { /* ignore */ } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(`${base}/?test=1`);
  await page.waitForFunction(() => window.__ps, null, { timeout: 8000 });
  // an image doc first: no strip at all, canvas exactly as release 1
  await page.evaluate(() => window.__ps.newProject({ w: 32, h: 32, name: 'img' }));
  const img = await page.evaluate(() => {
    const s = document.getElementById('framestrip'), a = document.getElementById('anim-overlay');
    return { strip: s ? getComputedStyle(s).display : 'missing', kind: document.body.dataset.kind, overlay: !!a, rows: getComputedStyle(document.body).gridTemplateRows.split(' ').length };
  });
  check(`${tag}: image doc hides the frame strip`, img.strip === 'none' && img.kind === 'image' && img.overlay, JSON.stringify(img));
  const imgZoom = await page.evaluate(() => window.__ps.view.view.zoom);
  await page.evaluate(() => window.__ps.goHome());
  await page.waitForFunction(() => document.body.dataset.screen === 'home');
  await page.evaluate(() => window.__ps.newProject({ kind: 'character', name: 'hero' }));
  await page.waitForFunction(() => document.body.dataset.screen === 'editor' && document.body.dataset.kind === 'character');
  await swatch(page, 14);
  await penStroke(page, [[10, 12], [16, 8], [22, 12], [22, 26], [10, 26], [10, 12]]);
  await page.locator('#framestrip [data-frame="idle/down/1"]').click();
  await swatch(page, 23);
  await penStroke(page, [[12, 14], [20, 14], [20, 24], [12, 24]]);
  await page.waitForTimeout(300);
  const r = await page.evaluate(() => {
    const vw = innerWidth, vh = innerHeight;
    const strip = document.getElementById('framestrip').getBoundingClientRect();
    const btns = [...document.querySelectorAll('#framestrip button')].filter((b) => b.offsetParent !== null).map((b) => {
      const q = b.getBoundingClientRect();
      return { n: b.dataset.pose || b.dataset.op || b.dataset.frame || b.className, w: q.width, h: q.height, r: q.right, b: q.bottom, l: q.left };
    });
    const ws = document.getElementById('workspace').getBoundingClientRect();
    return { vw, vh, strip: { l: strip.left, r: strip.right, t: strip.top, b: strip.bottom }, btns, zoom: window.__ps.view.view.zoom, ws: { b: ws.bottom, t: ws.top }, sw: document.documentElement.scrollWidth };
  });
  const small = r.btns.filter((b) => b.w < 43.5 || b.h < 43.5);
  check(`${tag}: ${r.btns.length} visible strip buttons`, r.btns.length >= 12, String(r.btns.length));
  check(`${tag}: every strip button is at least 44x44`, small.length === 0, JSON.stringify(small));
  check(`${tag}: strip right edge is inside the viewport`, r.strip.r <= r.vw + 0.5 && r.strip.l >= 0 && r.btns.filter((b) => !/\//.test(b.n)).every((b) => b.r <= r.vw + 0.5 && b.l >= -0.5), JSON.stringify(r.strip));
  check(`${tag}: strip bottom stays above the palette bar and in the viewport`, r.strip.b <= r.vh && r.strip.t >= r.ws.b - 1, JSON.stringify(r));
  check(`${tag}: no horizontal overflow`, r.sw <= r.vw, String(r.sw));
  check(`${tag}: zoom is an integer >= 4`, Number.isInteger(r.zoom) && r.zoom >= 4, `zoom=${r.zoom}`);
  check(`${tag}: onion skin is showing on frame 1`, await page.evaluate(() => !!window.__ps.view.onion));
  const pad = await page.evaluate(() => {
    const btns = [...document.querySelectorAll('#anim-overlay .dirpad [data-dir]')].map((b) => { const q = b.getBoundingClientRect(); return { w: q.width, h: q.height }; });
    const p = document.querySelector('#anim-overlay .dirpad').getBoundingClientRect();
    const c = document.getElementById('canvas').getBoundingClientRect();
    const v = window.__ps.view.view, d = window.__ps.doc;
    const cl = c.left + v.panX, cr = cl + d.w * v.zoom, ct = c.top + v.panY, cb = ct + d.h * v.zoom;
    return { n: btns.length, small: btns.filter((q) => q.w < 43.5 || q.h < 43.5).length, overlap: !(p.right <= cl || p.left >= cr || p.bottom <= ct || p.top >= cb), inView: p.right <= innerWidth && p.left >= 0, portrait: innerHeight > innerWidth };
  });
  check(`${tag}: direction pad has 8 buttons, all at least 44x44`, pad.n === 8 && pad.small === 0, JSON.stringify(pad));
  check(`${tag}: the pad is inside the viewport and does not overlap the fitted canvas`, pad.inView && !pad.overlap, JSON.stringify(pad));
  check(`${tag}: ▦ grid button is shown`, await page.evaluate(() => { const g = document.querySelector('#framestrip .grid-btn'); return !!g && g.offsetParent !== null; }));
  // R11: on a LINKED frame no overlay panel covers the fitted canvas (banner + pad), buttons stay >= 44 px
  await page.evaluate(() => window.__ps.gotoFrame('idle/down_left/0'));
  await page.waitForTimeout(200);
  const ov = await page.evaluate(() => {
    const rect = (e) => { const q = e.getBoundingClientRect(); return { l: q.left, t: q.top, r: q.right, b: q.bottom }; };
    const c = document.getElementById('canvas').getBoundingClientRect();
    const v = window.__ps.view.view, d = window.__ps.doc;
    const cv = { l: c.left + v.panX, t: c.top + v.panY, r: c.left + v.panX + d.w * v.zoom, b: c.top + v.panY + d.h * v.zoom };
    const hit = (a) => !(a.r <= cv.l || a.l >= cv.r || a.b <= cv.t || a.t >= cv.b);
    const banner = document.querySelector('#anim-overlay .link-banner');
    const btns = [...document.querySelectorAll('#anim-overlay .dirpad button, #anim-overlay .link-banner button')].map((b) => { const q = b.getBoundingClientRect(); return Math.min(q.width, q.height); });
    return { bannerShown: banner.offsetParent !== null, padHit: hit(rect(document.querySelector('#anim-overlay .dirpad'))), bannerHit: hit(rect(banner)), minBtn: Math.min(...btns), zoom: v.zoom, canvas: cv, banner: rect(banner) };
  });
  console.log(`  ${tag}: linked frame zoom = ${ov.zoom}`);
  check(`${tag}: linked frame shows the banner`, ov.bannerShown, JSON.stringify(ov));
  check(`${tag}: neither the pad nor the banner covers the fitted canvas (linked frame)`, !ov.padHit && !ov.bannerHit, JSON.stringify(ov));
  check(`${tag}: pad and banner buttons are at least 44 px, zoom is an integer (linked frame)`, ov.minBtn >= 43.5 && Number.isInteger(ov.zoom), JSON.stringify(ov));
  // Task 8 / R13: the loop preview (default position) never covers the fitted canvas, the pad or the banner, in
  // either orientation, with and without the layers drawer; drawing still works (hit test); buttons are >= 44 px
  const previewGeo = () => page.evaluate(() => {
    const rect = (e) => { const q = e.getBoundingClientRect(); return { l: q.left, t: q.top, r: q.right, b: q.bottom }; };
    const hit = (a, b) => !(a.r <= b.l || a.l >= b.r || a.b <= b.t || a.t >= b.b);
    const c = document.getElementById('canvas').getBoundingClientRect();
    const v = window.__ps.view.view, d = window.__ps.doc;
    const cv = { l: c.left + v.panX, t: c.top + v.panY, r: c.left + v.panX + d.w * v.zoom, b: c.top + v.panY + d.h * v.zoom };
    const panel = document.querySelector('#anim-overlay .anim-preview');
    if (!panel || panel.offsetParent === null) return { shown: false };
    const pr = rect(panel), pad = rect(document.querySelector('#anim-overlay .dirpad'));
    const ban = document.querySelector('#anim-overlay .link-banner');
    const br = ban && ban.offsetParent !== null ? rect(ban) : null;
    const pts = [[(cv.l + cv.r) / 2, (cv.t + cv.b) / 2], [cv.l + 3, cv.t + 3], [cv.r - 3, cv.t + 3], [cv.l + 3, cv.b - 3], [cv.r - 3, cv.b - 3]];
    const hits = pts.map(([x, y]) => { const e = document.elementFromPoint(x, y); return e ? (e.id || e.tagName) : 'none'; });
    const btns = [...panel.querySelectorAll('button')].filter((b) => b.offsetParent !== null).map((b) => { const q = b.getBoundingClientRect(); return { n: b.dataset.act || b.className, w: Math.round(q.width), h: Math.round(q.height), t: b.textContent.trim() }; });
    return { shown: true, panel: pr, coversCanvas: hit(pr, cv), coversPad: hit(pr, pad), coversBanner: br ? hit(pr, br) : false, banner: !!br, inView: pr.l >= 0 && pr.t >= 0 && pr.r <= innerWidth && pr.b <= innerHeight, hits, btns, zoom: v.zoom, collapsed: panel.classList.contains('collapsed'), dragged: window.__ps.settings.previewX != null };
  });
  const checkPreview = (what, g) => {
    check(`${tag}: preview is shown (${what})`, g.shown, JSON.stringify(g));
    if (!g.shown) return;
    check(`${tag}: preview covers neither the fitted canvas, the pad nor the banner (${what})`, !g.coversCanvas && !g.coversPad && !g.coversBanner && g.inView && !g.dragged, JSON.stringify(g));
    check(`${tag}: canvas centre and corners hit the drawing canvas (${what})`, g.hits.every((h) => h === 'canvas'), JSON.stringify(g.hits));
    check(`${tag}: preview buttons are at least 44 px and show a label (${what})`, g.btns.length >= 1 && g.btns.every((b) => b.w >= 43.5 && b.h >= 43.5 && b.t.length > 0), JSON.stringify(g.btns));
  };
  const g8 = await previewGeo();
  check(`${tag}: the preview shows the banner case (linked frame)`, g8.banner === true, JSON.stringify(g8));
  checkPreview('layers closed', g8);
  check(`${tag}: expanded preview has all four labelled buttons`, g8.btns.length === 4 && ['กรอบตัว', 'จุดเท้า', 'ย่อ'].every((t) => g8.btns.some((b) => b.t === t)) && g8.btns.some((b) => /^[123]×$/.test(b.t)), JSON.stringify(g8.btns));
  await page.locator('#btn-layers').click();
  await page.waitForTimeout(350);
  checkPreview('layers open', await previewGeo());
  console.log(`  ${tag}: zoom with layers open = ${(await previewGeo()).zoom}`);
  await page.locator('#anim-overlay .anim-preview [data-act="collapse"]').click();
  await page.waitForTimeout(150);
  const gc = await previewGeo();
  check(`${tag}: collapsed chip is 44x44`, gc.collapsed && Math.round(gc.panel.r - gc.panel.l) === 44 && Math.round(gc.panel.b - gc.panel.t) === 44, JSON.stringify(gc));
  checkPreview('collapsed chip, layers open', gc);
  await page.locator('#btn-layers').click();
  await page.waitForTimeout(350);
  checkPreview('collapsed chip, layers closed', await previewGeo());
  await page.locator('#anim-overlay .anim-preview [data-act="expand"]').click();
  await page.waitForTimeout(150);
  checkPreview('expanded again', await previewGeo());
  console.log(`  ${tag}: R13 zoom = ${g8.zoom}`);
  const lbls = await page.evaluate(() => [...document.querySelectorAll('#framestrip .fs-btn')].filter((b) => b.offsetParent !== null).map((b) => {
    const l = b.querySelector('.fs-lbl');
    return { n: b.dataset.op || b.className, t: l ? l.textContent.trim() : '', h: l ? l.getBoundingClientRect().height : 0 };
  }));
  check(`${tag}: every op button shows a visible label`, lbls.length === 6 && lbls.every((x) => x.t && x.h >= 1), JSON.stringify(lbls));
  // pose changes must not re-fit the canvas (landscape: the 6-frame poses keep the strip on one row)
  const geo = () => page.evaluate(() => {
    const v = window.__ps.view.view, st = document.getElementById('framestrip').getBoundingClientRect();
    const tops = new Set([...document.querySelectorAll('#framestrip button')].filter((b) => b.offsetParent !== null).map((b) => Math.round(b.getBoundingClientRect().top / 40)));
    return { zoom: v.zoom, panX: v.panX, panY: v.panY, h: Math.round(st.height), w: Math.round(st.width), right: Math.round(Math.max(...[...document.querySelectorAll('#framestrip button:not(.fs-thumb)')].filter((b) => b.offsetParent !== null).map((b) => b.getBoundingClientRect().right))) };
  });
  await page.locator('#framestrip [data-pose="idle"]').click();
  const g0 = await geo();
  await page.locator('#framestrip [data-pose="attack"]').click();
  await page.waitForTimeout(150);
  const g1 = await geo();
  await page.locator('#framestrip [data-pose="idle"]').click();
  await page.waitForTimeout(150);
  const g2 = await geo();
  console.log(`  ${tag}: strip content right edge on idle ${g0.right}, on attack ${g1.right} (viewport ${r.vw}), strip height ${g0.h}/${g1.h}`);
  check(`${tag}: idle -> attack -> idle keeps zoom, canvas rect and strip height`, g0.zoom === g1.zoom && g1.zoom === g2.zoom && g0.panX === g1.panX && g0.panY === g1.panY && g0.panX === g2.panX && g0.panY === g2.panY && g0.h === g1.h && g1.h === g2.h, JSON.stringify([g0, g1, g2]));
  if (!tag.includes('portrait')) check(`${tag}: strip stays one row on attack`, g1.h <= 90, JSON.stringify(g1));
  await shot(page, file);
  check(`${tag}: no console errors`, errors.length === 0, errors.join(' | '));
  // back to an image doc: the strip disappears again and the fit is the release-1 fit
  await page.evaluate(() => window.__ps.goHome());
  await page.waitForFunction(() => document.body.dataset.screen === 'home');
  await page.evaluate(() => window.__ps.newProject({ w: 32, h: 32, name: 'img2' }));
  const back = await page.evaluate(() => ({ s: getComputedStyle(document.getElementById('framestrip')).display, z: window.__ps.view.view.zoom }));
  const imgHit = await page.evaluate(() => {
    const c = document.getElementById('canvas').getBoundingClientRect();
    const v = window.__ps.view.view, d = window.__ps.doc;
    const l = c.left + v.panX, t = c.top + v.panY, r = l + d.w * v.zoom, b = t + d.h * v.zoom;
    return [[(l + r) / 2, (t + b) / 2], [l + 3, t + 3], [r - 3, t + 3], [l + 3, b - 3], [r - 3, b - 3]].map(([x, y]) => { const e = document.elementFromPoint(x, y); return e ? (e.id || e.tagName) : 'none'; });
  });
  check(`${tag}: image doc canvas centre and corners hit the drawing canvas`, imgHit.every((h) => h === 'canvas'), JSON.stringify(imgHit));
  check(`${tag}: image doc after a character has no strip and the same zoom`, back.s === 'none' && back.z === imgZoom, JSON.stringify({ back, imgZoom }));
  await browser.close();
}

// R11/R13/R14: on every iPad size, in both orientations, with the layers drawer closed and open, no overlay panel at its
// default position (pad, linked banner, preview expanded at 3x or collapsed, each with its 4 px shadow) intersects the
// fitted canvas or another panel; every button is the topmost element at its centre; the canvas is identical on a
// linked and a non-linked frame; and the pad stays left of the drawer.
async function overlaySafe(label, launcher, contextOpts, tag) {
  console.log(`== overlay safety ${label}`);
  const browser = await launcher.launch({ headless: true });
  const ctx = await browser.newContext(contextOpts);
  await ctx.addInitScript(() => { try { localStorage.setItem('ps.onboarded', '1'); } catch { /* ignore */ } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(`${base}/?test=1`);
  await page.waitForFunction(() => window.__ps, null, { timeout: 8000 });
  const zoomRow = {};
  const zoomNow = () => page.evaluate(() => window.__ps.view.view.zoom);
  const drawer = async (open) => {
    const isOpen = await page.evaluate(() => document.getElementById('drawer').classList.contains('open'));
    if (isOpen !== open) { await page.locator('#btn-layers').click(); await page.waitForTimeout(400); }
  };
  // image doc zooms first (release-1 fit must not change)
  await page.evaluate(() => window.__ps.newProject({ w: 32, h: 32, name: 'img' }));
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
  for (const open of [false, true]) { await drawer(open); zoomRow[`image drawer ${open ? 'open' : 'closed'}`] = await zoomNow(); }
  await drawer(false);
  await page.evaluate(() => window.__ps.goHome());
  await page.waitForFunction(() => document.body.dataset.screen === 'home');
  await page.evaluate(() => window.__ps.newProject({ kind: 'character', name: 'hero' }));
  await page.waitForFunction(() => document.body.dataset.screen === 'editor' && document.body.dataset.kind === 'character');
  const probe = () => page.evaluate(() => {
    const rect = (e) => { const q = e.getBoundingClientRect(); return { l: q.left, t: q.top, r: q.right, b: q.bottom }; };
    const grow = (a, n) => ({ l: a.l, t: a.t, r: a.r + n, b: a.b + n }); // the 4 px drop shadow falls right and down
    const hit = (a, c) => !(a.r <= c.l || a.l >= c.r || a.b <= c.t || a.t >= c.b);
    const cEl = document.getElementById('canvas').getBoundingClientRect();
    const v = window.__ps.view.view, d = window.__ps.doc;
    const cv = { l: cEl.left + v.panX, t: cEl.top + v.panY, r: cEl.left + v.panX + d.w * v.zoom, b: cEl.top + v.panY + d.h * v.zoom };
    const vis = (e) => e && e.offsetParent !== null;
    const pad = document.querySelector('#anim-overlay .dirpad'), banner = document.querySelector('#anim-overlay .link-banner'), prev = document.querySelector('#anim-overlay .anim-preview');
    const panels = { pad: rect(pad), prev: grow(rect(prev), 4) };
    if (vis(banner)) panels.banner = grow(rect(banner), 4);
    const names = Object.keys(panels);
    const canvasHits = names.filter((n) => hit(panels[n], cv));
    const pairHits = [];
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) if (hit(panels[names[i]], panels[names[j]])) pairHits.push(names[i] + '+' + names[j]);
    const badTop = [];
    for (const b of document.querySelectorAll('#anim-overlay .dirpad button, #anim-overlay .link-banner button, #anim-overlay .anim-preview button')) {
      if (!vis(b)) continue;
      const q = b.getBoundingClientRect();
      const e = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2);
      if (e !== b && !b.contains(e)) badTop.push(b.dataset.dir || b.dataset.act || b.className);
    }
    const pts = [[(cv.l + cv.r) / 2, (cv.t + cv.b) / 2], [cv.l + 3, cv.t + 3], [cv.r - 3, cv.t + 3], [cv.l + 3, cv.b - 3], [cv.r - 3, cv.b - 3]];
    const canvasTop = pts.map(([x, y]) => { const e = document.elementFromPoint(x, y); return e ? (e.id || e.tagName) : 'none'; });
    const dr = document.getElementById('drawer');
    const drawerOpen = dr.classList.contains('open');
    const dl = dr.getBoundingClientRect();
    const landscapeDrawer = drawerOpen && innerWidth > innerHeight;
    const ovr = rect(document.getElementById('anim-overlay'));
    return { padRaw: rect(pad), bannerRaw: vis(banner) ? rect(banner) : null, ovr, landscape: innerWidth > innerHeight, canvasHits, pairHits, badTop, canvasTop, cv, zoom: v.zoom, bannerShown: vis(banner), padInsideDrawer: landscapeDrawer ? rect(pad).r <= dl.left + 0.5 : true, overflow: vis(banner) ? banner.scrollWidth > banner.clientWidth + 1 : false, rect: JSON.stringify(panels) };
  });
  let first = true;
  for (const open of [false, true]) {
    await drawer(open);
    const dtag = `${tag} drawer ${open ? 'open' : 'closed'}`;
    for (const mode of ['3x', 'collapsed']) {
      // preview state through its own buttons: expanded at 3x, or collapsed to the chip
      await page.evaluate((mode) => {
        const root = document.querySelector('#anim-overlay .anim-preview');
        const click = (sel) => root.querySelector(sel).click();
        if (root.classList.contains('collapsed')) click('[data-act="expand"]');
        for (let i = 0; i < 3 && !/3/.test(root.querySelector('[data-act="scale"]').textContent); i++) click('[data-act="scale"]');
        if (mode === 'collapsed') click('[data-act="collapse"]');
      }, mode);
      await page.waitForTimeout(150);
      await page.evaluate(() => window.__ps.gotoFrame('idle/down/0'));
      await page.waitForTimeout(100);
      const free = await probe();
      await page.evaluate(() => window.__ps.gotoFrame('idle/down_left/0'));
      await page.waitForTimeout(150);
      const r = await probe();
      const ctxs = `${dtag} preview ${mode}`;
      check(`${ctxs}: banner shows on the linked frame`, r.bannerShown, r.rect);
      check(`${ctxs}: no panel (pad, banner, preview) intersects the fitted canvas`, r.canvasHits.length === 0, JSON.stringify(r));
      check(`${ctxs}: no panel intersects another panel`, r.pairHits.length === 0, JSON.stringify(r));
      check(`${ctxs}: every pad/banner/preview button is the topmost element at its centre`, r.badTop.length === 0, JSON.stringify(r.badTop));
      check(`${ctxs}: canvas centre and corners hit the canvas`, r.canvasTop.every((h) => h === 'canvas'), JSON.stringify(r.canvasTop));
      check(`${ctxs}: the canvas rect is the same on a linked and a non-linked frame`, JSON.stringify(free.cv) === JSON.stringify(r.cv) && free.zoom === r.zoom, JSON.stringify([free.cv, r.cv]));
      check(`${ctxs}: the pad's right edge is left of the drawer`, r.padInsideDrawer, r.rect);
      check(`${ctxs}: the banner text does not overflow the banner`, !r.overflow);
      if (r.landscape) {
        check(`${ctxs}: landscape banner sits under the pad (top at or below the pad bottom)`, r.bannerRaw.t >= r.padRaw.b - 0.5, JSON.stringify([r.padRaw, r.bannerRaw]));
        check(`${ctxs}: landscape banner lies within the pad column`, r.bannerRaw.l >= r.padRaw.l - 0.5 && r.bannerRaw.r <= r.padRaw.r + 0.5, JSON.stringify([r.padRaw, r.bannerRaw]));
        check(`${ctxs}: landscape banner (with its shadow) fits inside the work area`, r.bannerRaw.b + 4 <= r.ovr.b + 0.5, JSON.stringify([r.bannerRaw, r.ovr]));
      }
      if (first) { first = false; }
      if (mode === '3x') zoomRow[`character drawer ${open ? 'open' : 'closed'}`] = r.zoom;
    }
  }
  await drawer(false);
  console.log(`  ${tag} zoom table: ${JSON.stringify(zoomRow)}`);
  check(`${tag}: no console errors`, errors.length === 0, errors.join(' | '));
  await browser.close();
}

// the menu popover on a character doc (the ทิศ row), for the owner to look at
// R15: the strip never wraps in landscape, never changes height between poses, and keeps every pose tab and
// op button fully visible and tappable. Run on the iPad Pro 11, the owner's iPad 8 and an iPad mini-size screen.
async function stripStable(label, launcher, contextOpts, tag) {
  console.log(`== strip stable ${label}`);
  const browser = await launcher.launch({ headless: true });
  const ctx = await browser.newContext(contextOpts);
  await ctx.addInitScript(() => { try { localStorage.setItem('ps.onboarded', '1'); } catch { /* ignore */ } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(`${base}/?test=1`);
  await page.waitForFunction(() => window.__ps, null, { timeout: 8000 });
  const landscape = contextOpts.viewport.width > contextOpts.viewport.height;
  const geo = () => page.evaluate(() => {
    const v = window.__ps.view.view, st = document.getElementById('framestrip').getBoundingClientRect();
    return { h: Math.round(st.height), zoom: v.zoom, panX: v.panX, panY: v.panY };
  });
  const layout = () => page.evaluate(() => {
    const vw = innerWidth, vh = innerHeight;
    const st = document.getElementById('framestrip').getBoundingClientRect();
    const cy = (e) => { const q = e.getBoundingClientRect(); return (q.top + q.bottom) / 2; };
    const tapBtns = [...document.querySelectorAll('#framestrip .fs-pose, #framestrip .fs-btn, #framestrip .fs-feet')].filter((b) => b.offsetParent !== null);
    const bad = [];
    for (const b of tapBtns) {
      const q = b.getBoundingClientRect();
      const inside = q.left >= -0.5 && q.top >= -0.5 && q.right <= vw + 0.5 && q.bottom <= vh + 0.5;
      const hit = document.elementFromPoint((q.left + q.right) / 2, (q.top + q.bottom) / 2);
      if (!inside || !(hit && b.contains(hit))) bad.push({ n: b.dataset.pose || b.dataset.op || b.className, inside, hit: hit ? hit.className : null, r: [q.left, q.right] });
    }
    const rowEls = [...document.querySelectorAll('#framestrip .fs-pose, #framestrip .fs-thumbs, #framestrip .fs-btn, #framestrip .fs-feet')].filter((b) => b.offsetParent !== null);
    const cys = rowEls.map(cy);
    const poseCy = [...document.querySelectorAll('#framestrip .fs-pose, #framestrip .fs-btn, #framestrip .fs-feet')].filter((b) => b.offsetParent !== null).map(cy);
    return { bad, oneRow: Math.max(...cys) - Math.min(...cys) <= 12, row1: Math.max(...poseCy) - Math.min(...poseCy) <= 12, n: tapBtns.length, stripH: Math.round(st.height) };
  });
  let g0h = 0;
  const cases = [['human', ['attack', 'death', 'hurt', 'walk']], ['animal', ['walk', 'attack', 'death']]];
  for (const [template, poses] of cases) {
    await page.evaluate((t) => window.__ps.newProject({ kind: 'character', name: 'c', template: t }), template);
    await page.waitForFunction(() => document.body.dataset.screen === 'editor' && document.body.dataset.kind === 'character');
    await page.locator('#framestrip [data-pose="idle"]').click();
    await page.waitForTimeout(200);
    const g0 = await geo();
    g0h = g0.h;
    const lay0 = await layout();
    check(`${tag} ${template}: pose tabs and op buttons are fully visible and tappable`, lay0.bad.length === 0 && lay0.n >= 10, JSON.stringify(lay0));
    if (landscape) check(`${tag} ${template}: landscape strip is one row on idle`, lay0.oneRow && g0.h <= 84, JSON.stringify([lay0, g0]));
    for (const pose of poses) {
      await page.locator(`#framestrip [data-pose="${pose}"]`).click();
      await page.waitForTimeout(150);
      const g1 = await geo();
      const lay = await layout();
      await page.locator('#framestrip [data-pose="idle"]').click();
      await page.waitForTimeout(150);
      const g2 = await geo();
      check(`${tag} ${template}: idle -> ${pose} -> idle keeps strip height, zoom and canvas rect`, JSON.stringify(g0) === JSON.stringify(g1) && JSON.stringify(g1) === JSON.stringify(g2), JSON.stringify([g0, g1, g2]));
      check(`${tag} ${template} ${pose}: tabs and buttons visible and tappable${landscape ? ', one row' : ''}`, lay.bad.length === 0 && (!landscape || lay.oneRow), JSON.stringify(lay));
    }
  }
  // the last frame of ตาย is scrolled fully into the thumbnail group
  await page.evaluate(() => window.__ps.gotoFrame('death/down/5'));
  await page.waitForTimeout(150);
  const last = await page.evaluate(() => {
    const g = document.querySelector('#framestrip .fs-thumbs').getBoundingClientRect();
    const t = document.querySelector('#framestrip [data-frame="death/down/5"]').getBoundingClientRect();
    return { inside: t.left >= g.left - 0.5 && t.right <= g.right + 0.5 && t.top >= g.top - 0.5 && t.bottom <= g.bottom + 0.5, g: [g.left, g.right], t: [t.left, t.right] };
  });
  check(`${tag}: death frame 6 thumbnail is fully inside the thumbnail group`, last.inside, JSON.stringify(last));
  await page.evaluate(() => window.__ps.gotoFrame('idle/down/0'));
  // undo / pad style jumps scroll too
  await page.evaluate(() => window.__ps.gotoFrame('death/down/0'));
  await page.evaluate(() => window.__ps.gotoFrame('death/down/4'));
  const mid = await page.evaluate(() => {
    const g = document.querySelector('#framestrip .fs-thumbs').getBoundingClientRect();
    const t = document.querySelector('#framestrip [data-frame="death/down/4"]').getBoundingClientRect();
    return t.left >= g.left - 0.5 && t.right <= g.right + 0.5;
  });
  check(`${tag}: frame 5 of ตาย is scrolled into view too`, mid);
  // the real ▦ button (Task 9) sits in the strip: visible, hittable, no wrap, nothing clipped, same height on every pose
  await page.evaluate(() => window.__ps.gotoFrame('death/down/0'));
  await page.waitForTimeout(150);
  const gb = await page.evaluate(() => {
    const g = document.querySelector('#framestrip .grid-btn');
    const q = g.getBoundingClientRect();
    const hit = document.elementFromPoint((q.left + q.right) / 2, (q.top + q.bottom) / 2);
    return { shown: g.offsetParent !== null, w: Math.round(q.width), h: Math.round(q.height), hittable: !!hit && g.contains(hit), inside: q.left >= -0.5 && q.right <= innerWidth + 0.5 && q.top >= -0.5 && q.bottom <= innerHeight + 0.5, label: g.textContent.trim(), aria: g.getAttribute('aria-label') };
  });
  const lay = await layout();
  const gNow = await geo();
  check(`${tag}: with ▦ the strip is ${landscape ? 'one row (at most 84 px)' : 'two rows (at most 150 px)'} high and its layout is still the idle one`, gNow.h === g0h && gNow.h <= (landscape ? 84 : 150), JSON.stringify([gNow, g0h]));
  console.log(`  ${tag}: with the real ▦ strip height ${gNow.h}, row1 ${lay.row1}, oneRow ${lay.oneRow}, ▦ ${JSON.stringify(gb)}`);
  check(`${tag}: ▦ is visible, labelled ทั้งตัว, at least 44 px, inside the viewport and hittable`, gb.shown && gb.w >= 44 && gb.h >= 44 && gb.inside && gb.hittable && gb.label === 'ทั้งตัว' && gb.aria === 'ตารางทั้งตัว', JSON.stringify(gb));
  check(`${tag}: with ▦ nothing wraps or is clipped${landscape ? ' (one row)' : ''}`, lay.bad.length === 0 && (landscape ? lay.oneRow : lay.row1 || contextOpts.viewport.width < 800), JSON.stringify(lay));
  check(`${tag}: strip no console errors`, errors.length === 0, errors.join(' | '));
  await browser.close();
}

// Whole-sheet grid (Task 9) on the owner's iPad 8: cells >= 44 px, every cell reachable, the X button and corner
// cells hittable, the sheet sits over the lower half and above the strip, and a picture for the owner to look at.
// F3: .pressed (the iPad has no reliable :active) must invert the bevel on the new controls; buttons with
// children also drop the child 1px. Missing selectors fail the check so a rename cannot hide a gap.
async function pressLook(page, tag, what, list) {
  const res = await page.evaluate((list) => {
    const out = {};
    for (const [name, sel, kids] of list) {
      const e = [...document.querySelectorAll(sel)].find((x) => x.offsetParent !== null && !x.disabled);
      if (!e) { out[name] = { missing: true }; continue; }
      const before = getComputedStyle(e).boxShadow;
      const c = kids ? e.firstElementChild : null;
      const cBefore = c ? getComputedStyle(c).transform : null;
      e.classList.add('pressed');
      const after = getComputedStyle(e).boxShadow;
      const cAfter = c ? getComputedStyle(c).transform : null;
      e.classList.remove('pressed');
      out[name] = { changed: after !== before, childMoved: kids ? (!!c && cAfter !== cBefore) : true };
    }
    return out;
  }, list);
  check(`${tag}: .pressed inverts the bevel (and drops the child) on ${what}`, Object.values(res).every((v) => !v.missing && v.changed && v.childMoved), JSON.stringify(res));
}

async function gridShots(label, launcher, contextOpts, file, tag) {
  console.log(`== grid ${label}`);
  const browser = await launcher.launch({ headless: true });
  const ctx = await browser.newContext(contextOpts);
  await ctx.addInitScript(() => { try { localStorage.setItem('ps.onboarded', '1'); } catch { /* ignore */ } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(`${base}/?test=1`);
  await page.waitForFunction(() => window.__ps, null, { timeout: 8000 });
  await page.evaluate(() => window.__ps.newProject({ kind: 'character', name: 'hero' }));
  await page.waitForFunction(() => document.body.dataset.screen === 'editor' && document.body.dataset.kind === 'character');
  // draw a different little figure on a handful of frames (pixels from code) so the picture shows the cell states
  for (const [k, c] of [['idle/down/0', 14], ['idle/down/1', 14], ['walk/right/0', 23], ['walk/right/1', 23], ['attack/up/2', 8], ['death/right/5', 30]]) {
    await page.evaluate((k) => window.__ps.gotoFrame(k), k);
    await swatch(page, c);
    await penStroke(page, [[12, 12], [20, 12], [20, 26], [12, 26], [12, 12]]);
  }
  await page.evaluate(() => { window.__ps.doc.sheet.drafts.push('hurt/down/1', 'hurt/right/0'); window.__ps.gotoFrame('idle/down/0'); });
  await page.waitForTimeout(300);
  const stripBefore = await page.evaluate(() => { const q = document.getElementById('framestrip').getBoundingClientRect(); return { top: q.top, h: q.height }; });
  await pressLook(page, tag, 'the strip and the pad', [
    ['pose', '#framestrip .fs-pose[aria-pressed="false"]', true], ['poseOn', '#framestrip .fs-pose[aria-pressed="true"]', true],
    ['btn', '#framestrip .fs-btn', true], ['feet', '#framestrip .fs-feet', false], ['thumb', '#framestrip .fs-thumb', false],
    ['pad', '#anim-overlay .dp-btn[aria-pressed="false"]', true], ['padOn', '#anim-overlay .dp-btn[aria-pressed="true"]', true],
  ]);
  await page.evaluate(() => window.__ps.gotoFrame('walk/down_left/0'));
  await page.waitForTimeout(250);
  await pressLook(page, tag, 'the linked-banner button', [['lb', '#anim-overlay .lb-btn', false]]);
  await page.evaluate(() => window.__ps.gotoFrame('idle/down/0'));
  await page.waitForTimeout(150);
  await page.locator('#framestrip .grid-btn').click();
  await page.waitForTimeout(400);
  const G = '#animgrid';
  await pressLook(page, tag, 'the grid cells and ✕', [
    ['cellDrawn', `${G} .cell.is-drawn`, false], ['cellEmpty', `${G} .cell.is-empty`, false], ['close', `${G} .ag-close`, true],
  ]);
  const geo = await page.evaluate((G) => {
    const g = document.querySelector(G), q = g.getBoundingClientRect(), sc = g.querySelector('.ag-scroll');
    const cells = [...g.querySelectorAll('.cell')];
    const small = cells.filter((c) => { const r = c.getBoundingClientRect(); return r.width < 43.5 || r.height < 43.5; }).length;
    const x = g.querySelector('.ag-close').getBoundingClientRect();
    const hit = (e) => { const r = e.getBoundingClientRect(); const h = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2); return !!h && e.contains(h); };
    const z = (e) => Number(getComputedStyle(e).zIndex);
    return {
      top: Math.round(q.top), bottom: Math.round(q.bottom), left: Math.round(q.left), right: Math.round(q.right), vh: innerHeight, vw: innerWidth,
      n: cells.length, small, closeW: x.width, closeH: x.height, closeHit: hit(g.querySelector('.ag-close')), closeInside: x.right <= innerWidth + 0.5 && x.top >= q.top - 0.5,
      scrollW: sc.scrollWidth, clientW: sc.clientWidth, scrollH: sc.scrollHeight, clientH: sc.clientHeight, zGrid: z(g), zOverlay: z(document.getElementById('anim-overlay')), zSel: z(document.getElementById('selbar')),
      zOverlayDlg: z(document.getElementById('overlay')),
      sw: document.documentElement.scrollWidth,
    };
  }, G);
  console.log(`  ${tag}: ${JSON.stringify(geo)}`);
  check(`${tag}: 184 cells, every one at least 44x44`, geo.n === 184 && geo.small === 0, JSON.stringify(geo));
  check(`${tag}: the sheet covers the lower part of the viewport (40 to 55 percent) and spans its width`, geo.bottom >= geo.vh - 1 && geo.top >= geo.vh * 0.45 - 2 && geo.top <= geo.vh * 0.6 + 2 && geo.left <= 0 && geo.right >= geo.vw, JSON.stringify(geo));
  check(`${tag}: the sheet is above the strip, the loop preview and the selection bar, below dialogs`, geo.zGrid > geo.zOverlay && geo.zGrid > geo.zSel && geo.zGrid < geo.zOverlayDlg, JSON.stringify(geo));
  check(`${tag}: the ✕ button is at least 44 px, inside and hittable`, geo.closeW >= 44 && geo.closeH >= 44 && geo.closeHit && geo.closeInside, JSON.stringify(geo));
  check(`${tag}: the page itself does not scroll sideways`, geo.sw <= geo.vw + 1, JSON.stringify(geo));
  check(`${tag}: the sheet scrolls sideways when 23 columns of 44+ px do not fit`, geo.scrollW > geo.clientW || geo.scrollW <= geo.vw, JSON.stringify(geo));
  const canvasTop = await page.evaluate(() => { const c = document.getElementById('canvas').getBoundingClientRect(); return { top: c.top, bottom: c.bottom }; });
  check(`${tag}: the canvas area above the sheet is unchanged`, JSON.stringify(await page.evaluate(() => { const q = document.getElementById('framestrip').getBoundingClientRect(); return { top: q.top, h: q.height }; })) === JSON.stringify(stripBefore) && canvasTop.top < geo.top, JSON.stringify([stripBefore, canvasTop, geo.top]));
  // every cell reachable: scroll to each corner and hit-test the corner cell (not covered by the sticky headers or the sheet edge)
  const corner = async (key) => {
    await page.evaluate(([G, key]) => { document.querySelector(`${G} .cell[data-frame="${key}"]`).scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [G, key]);
    await page.waitForTimeout(100);
    return page.evaluate(([G, key]) => {
      const c = document.querySelector(`${G} .cell[data-frame="${key}"]`), sc = document.querySelector(`${G} .ag-scroll`);
      const r = c.getBoundingClientRect(), s = sc.getBoundingClientRect();
      const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
      const hdr = document.querySelector(`${G} .ag-pose`).getBoundingClientRect(), lab = document.querySelector(`${G} .ag-row-label`).getBoundingClientRect();
      const edge = document.elementFromPoint(r.right - 1, (r.top + r.bottom) / 2), edgeL = document.elementFromPoint(r.left + 1, (r.top + r.bottom) / 2);
      return { w: Math.round(r.width * 10) / 10, edgeR: !!edge && c.contains(edge), edgeL: !!edgeL && c.contains(edgeL), hit: !!hit && c.contains(hit), inside: r.left >= s.left - 0.5 && r.right <= s.right + 0.5 && r.top >= s.top - 0.5 && r.bottom <= s.bottom + 0.5, underHeader: r.top < hdr.bottom - 0.5, underLabel: r.left < lab.right - 0.5 };
    }, [G, key]);
  };
  for (const [name, key] of [['pose-start walk', 'walk/down/0'], ['pose-start attack', 'attack/up/0'], ['top-left', 'idle/down/0'], ['top-right', 'death/down/5'], ['bottom-left', 'idle/down_left/0'], ['bottom-right', 'death/down_left/5']]) {
    const c = await corner(key);
    check(`${tag}: ${name} cell is reachable, 44 px wide to the pixel (hittable 1 px inside both edges)`, c.hit && c.edgeR && c.edgeL && c.w >= 43.5 && c.inside && !c.underHeader && !c.underLabel, JSON.stringify(c));
  }
  await page.evaluate((G) => { const sc = document.querySelector(`${G} .ag-scroll`); sc.scrollLeft = 0; sc.scrollTop = 0; }, G);
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(OUT, file) });
  const xHit = await page.evaluate(() => { const r = document.querySelector('#animgrid .ag-close').getBoundingClientRect(); const h = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2); return !!h && document.querySelector('#animgrid .ag-close').contains(h); });
  check(`${tag}: ✕ still hittable after scrolling`, xHit);
  // tap the real ✕ with touch
  await page.locator(`${G} .ag-close`).click();
  check(`${tag}: ✕ closes the sheet`, !(await page.locator(G).isVisible()));
  check(`${tag}: no console errors`, errors.length === 0, errors.join(' | '));
  await browser.close();
}

// New-work sheet and character cards (Task 10): nothing clipped, every target >= 44 px, in both orientations.
async function homeSheetShots(label, launcher, contextOpts, tag, file) {
  console.log(`== home sheet ${label}`);
  const browser = await launcher.launch({ headless: true });
  const ctx = await browser.newContext(contextOpts);
  await ctx.addInitScript(() => { try { localStorage.setItem('ps.onboarded', '1'); } catch { /* ignore */ } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(`${base}/?test=1`);
  await page.waitForFunction(() => window.__ps, null, { timeout: 8000 });
  const geo = () => page.evaluate(() => {
    const m = document.querySelector('.modal'), q = m.getBoundingClientRect();
    const btns = [...m.querySelectorAll('button:not([hidden]), input')].filter((b) => b.offsetParent !== null);
    const small = btns.filter((b) => { const r = b.getBoundingClientRect(); return r.width < 43.5 || r.height < 43.5; }).map((b) => b.className + ':' + Math.round(b.getBoundingClientRect().width) + 'x' + Math.round(b.getBoundingClientRect().height));
    const hidden = btns.filter((b) => { const r = b.getBoundingClientRect(); return r.left < q.left - 0.5 || r.right > q.right + 0.5 || r.top < q.top - 0.5 || r.bottom > q.bottom + 0.5 || r.bottom > innerHeight + 0.5 || r.right > innerWidth + 0.5; }).map((b) => b.className);
    const hit = btns.filter((b) => { const r = b.getBoundingClientRect(); const h = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2); return !h || !b.contains(h) && !h.contains(b); }).map((b) => b.className);
    return { n: btns.length, small, hidden, hit, noScroll: m.scrollHeight <= m.clientHeight + 1, top: Math.round(q.top), bottom: Math.round(q.bottom), vh: innerHeight, sw: document.documentElement.scrollWidth <= innerWidth };
  });
  await page.locator('#btn-new').click();
  await page.locator('.new-sheet').waitFor();
  await page.waitForTimeout(250);
  let g = await geo();
  check(`${tag}: image sheet fits, all targets >= 44 px`, g.small.length === 0 && g.hidden.length === 0 && g.hit.length === 0 && g.noScroll && g.sw, JSON.stringify(g));
  await shot(page, `${file}-image.png`);
  await page.locator('.kind-card[data-kind="character"]').click();
  await page.waitForTimeout(150);
  g = await geo();
  check(`${tag}: character sheet (human, mirror) fits, all targets >= 44 px`, g.small.length === 0 && g.hidden.length === 0 && g.hit.length === 0 && g.noScroll && g.n >= 8, JSON.stringify(g));
  await shot(page, `${file}-character.png`);
  // press feedback: .pressed mirrors :active with the inverted bevel (iPad has no reliable :active)
  const press = await page.evaluate(() => {
    const out = {};
    for (const [name, sel] of [['kind', '.kind-card[aria-pressed="false"]'], ['choice', '.choice[aria-pressed="false"]'], ['kindOn', '.kind-card[aria-pressed="true"]'], ['choiceOn', '.choice[aria-pressed="true"]']]) {
      const e = document.querySelector(sel);
      const before = getComputedStyle(e).boxShadow;
      e.classList.add('pressed');
      const cs = getComputedStyle(e);
      out[name] = { changed: cs.boxShadow !== before, moved: cs.transform !== 'none' };
      e.classList.remove('pressed');
    }
    return out;
  });
  check(`${tag}: .pressed inverts the bevel and drops 1px on kind cards and choices`, Object.values(press).every((v) => v.changed && v.moved), JSON.stringify(press));
  await page.locator('[data-template="animal"]').click();
  await page.locator('[data-dirmode="all8"]').click();
  await page.locator('.new-sheet input[type="text"]').fill('ซอมบี้สัตว์ที่ชื่อยาวมากๆ');
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  g = await geo();
  check(`${tag}: character sheet (animal, all 8) fits, all targets >= 44 px`, g.small.length === 0 && g.hidden.length === 0 && g.hit.length === 0 && g.noScroll, JSON.stringify(g));
  const sel = await page.evaluate(() => `${document.querySelector('[data-template][aria-pressed="true"]').dataset.template}/${document.querySelector('[data-dirmode][aria-pressed="true"]').dataset.dirmode}`);
  check(`${tag}: the choices are marked pressed`, sel === 'animal/all8', sel);
  await shot(page, `${file}-character-animal.png`);
  await page.locator('.mbtn.primary').click();
  await page.waitForFunction(() => document.body.dataset.screen === 'editor');
  const made = await page.evaluate(() => `${window.__ps.doc.kind}/${window.__ps.doc.sheet.template}/${window.__ps.doc.sheet.dirMode}/${window.__ps.doc.name}`);
  check(`${tag}: สร้าง makes the chosen character`, made === 'character/animal/all8/ซอมบี้สัตว์ที่ชื่อยาวมากๆ', made);
  await page.evaluate(() => window.__ps.autosave.flush({ commit: true }));
  await page.evaluate(() => window.__ps.newProject({ w: 16, h: 16, name: 'ภาพข้างๆ' }));
  await page.waitForFunction(() => document.body.dataset.screen === 'editor' && window.__ps.doc.name === 'ภาพข้างๆ');
  await page.evaluate(() => window.__ps.autosave.flush({ commit: true }));
  await page.evaluate(() => window.__ps.goHome());
  await page.waitForFunction(() => document.body.dataset.screen === 'home' && document.querySelectorAll('.card').length === 2);
  const badge = await page.evaluate(() => {
    const b = document.querySelector('.card-badge'), c = b.closest('.card'), m = c.querySelector('.card-more');
    const r = b.getBoundingClientRect(), mr = m.getBoundingClientRect(), cr = c.getBoundingClientRect();
    const overlap = !(r.right <= mr.left || r.left >= mr.right || r.bottom <= mr.top || r.top >= mr.bottom);
    return { text: b.textContent, fs: parseFloat(getComputedStyle(b).fontSize), overlap, inside: r.left >= cr.left && r.right <= cr.right && r.top >= cr.top && r.bottom <= cr.bottom, onlyOne: document.querySelectorAll('.card-badge').length, w: Math.round(r.width), h: Math.round(r.height) };
  });
  const tint = await page.evaluate(() => {
    const probe = document.createElement('i');
    probe.style.color = getComputedStyle(document.documentElement).getPropertyValue('--rune').trim();
    document.body.append(probe);
    const rune = getComputedStyle(probe).color;
    probe.remove();
    const b = document.querySelector('.card-badge'), cs = getComputedStyle(b);
    const thumb = b.closest('.card').querySelector('.thumb-frame').getBoundingClientRect(), r = b.getBoundingClientRect();
    return { rune, bg: cs.backgroundColor, fg: cs.color, family: cs.fontFamily, fs: cs.fontSize, overThumb: r.top < thumb.bottom && r.bottom > thumb.top };
  });
  check(`${tag}: the badge is neutral (not the rune colour), Departure 11px, off the thumbnail`, tint.bg !== tint.rune && tint.fg !== tint.rune && /Departure/.test(tint.family) && tint.fs === '11px' && !tint.overThumb, JSON.stringify(tint));
  check(`${tag}: one badge on the character card, readable, inside the card, off the menu button`, badge.text === 'ตัวละคร' && badge.onlyOne === 1 && badge.fs >= 11 && !badge.overlap && badge.inside, JSON.stringify(badge));
  await shot(page, `${file}-cards.png`);
  check(`${tag}: no console errors`, errors.length === 0, errors.join(' | '));
  await browser.close();
}

// Game export (Task 11): the Home header with its 4th button, the Home dialog and the editor dialog fit in both
// orientations, nothing clipped, every target >= 44 px.
async function gameExportShots(label, launcher, contextOpts, tag, file) {
  console.log(`== game export ${label}`);
  const browser = await launcher.launch({ headless: true });
  const ctx = await browser.newContext(contextOpts);
  await ctx.addInitScript(() => { try { localStorage.setItem('ps.onboarded', '1'); } catch { /* ignore */ } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(`${base}/?test=1`);
  await page.waitForFunction(() => window.__ps, null, { timeout: 8000 });
  for (const name of ['Walker', 'Brute Two', 'ซอมบี้ชื่อยาวมากๆๆ']) {
    await page.evaluate((n) => window.__ps.newProject({ kind: 'character', name: n }), name);
    await page.waitForFunction((n) => document.body.dataset.screen === 'editor' && window.__ps.doc.name === n, name);
    await page.evaluate(() => window.__ps.autosave.flush({ commit: true }));
  }
  const geo = (sel) => page.evaluate((sel) => {
    const m = document.querySelector(sel), q = m.getBoundingClientRect();
    const btns = [...m.querySelectorAll('button:not([hidden]), input')].filter((b) => b.offsetParent !== null);
    const small = btns.filter((b) => { const r = b.getBoundingClientRect(); return r.width < 43.5 || r.height < 43.5; }).map((b) => b.className + ':' + Math.round(b.getBoundingClientRect().width) + 'x' + Math.round(b.getBoundingClientRect().height));
    const hidden = btns.filter((b) => { const r = b.getBoundingClientRect(); return r.left < q.left - 0.5 || r.right > q.right + 0.5 || r.top < q.top - 0.5 || r.bottom > q.bottom + 0.5 || r.bottom > innerHeight + 0.5 || r.right > innerWidth + 0.5; }).map((b) => b.className);
    const hit = btns.filter((b) => { const r = b.getBoundingClientRect(); const h = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2); return !h || !b.contains(h) && !h.contains(b); }).map((b) => b.className);
    return { n: btns.length, small, hidden, hit, noScroll: m.scrollHeight <= m.clientHeight + 1, top: Math.round(q.top), bottom: Math.round(q.bottom), vh: innerHeight, sw: document.documentElement.scrollWidth <= innerWidth };
  }, sel);
  await page.evaluate(() => window.__ps.goHome());
  await page.waitForFunction(() => document.body.dataset.screen === 'home' && document.querySelectorAll('.card').length === 3);
  // header: one row, nothing clipped or wrapped
  const head = await page.evaluate(() => {
    const h = document.querySelector('.home-head'), hr = h.getBoundingClientRect();
    const items = [...h.children].filter((c) => c.offsetParent !== null);
    const tops = new Set(items.filter((c) => !c.classList.contains('spacer')).map((c) => Math.round(c.getBoundingClientRect().top + c.getBoundingClientRect().height / 2)));
    const btns = [...h.querySelectorAll('button')].filter((b) => b.offsetParent !== null);
    const g = document.getElementById('btn-game').getBoundingClientRect();
    return {
      oneRow: tops.size === 1, height: Math.round(hr.height), scrollOk: h.scrollWidth <= h.clientWidth + 0.5,
      inside: btns.every((b) => { const r = b.getBoundingClientRect(); return r.left >= hr.left - 0.5 && r.right <= hr.right + 0.5; }),
      small: btns.filter((b) => b.getBoundingClientRect().height < 43.5 || b.getBoundingClientRect().width < 43.5).map((b) => b.id),
      noOverlap: btns.every((b, i) => i === 0 || btns[i - 1].getBoundingClientRect().right <= b.getBoundingClientRect().left + 0.5),
      textFits: btns.every((b) => b.scrollWidth <= b.clientWidth + 0.5), game: `${Math.round(g.width)}x${Math.round(g.height)}`, n: btns.length, vw: innerWidth,
      pageScroll: document.documentElement.scrollWidth <= innerWidth,
    };
  });
  check(`${tag}: header shows 4 buttons in one row, nothing clipped`, head.n === 4 && head.oneRow && head.scrollOk && head.inside && head.noOverlap && head.textFits && head.small.length === 0 && head.pageScroll, JSON.stringify(head));
  await shot(page, `${file}-header.png`);
  // Home dialog: nothing checked, then all three checked with a bad id
  await page.locator('#btn-game').click();
  await page.locator('.game-list').waitFor();
  await page.waitForTimeout(250);
  let g = await geo('.modal');
  check(`${tag}: Home dialog fits, all targets >= 44 px`, g.small.length === 0 && g.hidden.length === 0 && g.hit.length === 0 && g.noScroll && g.sw && g.n >= 6, JSON.stringify(g));
  await shot(page, `${file}-home-dialog.png`);
  const picks = page.locator('.game-pick');
  for (let i = 0; i < 3; i++) await picks.nth(i).check();
  await page.locator('.game-row').nth(1).locator('.game-id').fill('Bad-Id');
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  g = await geo('.modal');
  check(`${tag}: Home dialog with an error message still fits`, g.small.length === 0 && g.hidden.length === 0 && g.hit.length === 0 && g.noScroll && g.sw, JSON.stringify(g));
  await shot(page, `${file}-home-dialog-error.png`);
  await page.locator('.mbtn.plain').click();
  // editor dialog
  await page.locator('.card-open').first().click();
  await page.waitForFunction(() => document.body.dataset.screen === 'editor' && document.body.dataset.kind === 'character');
  await page.locator('#btn-menu').click();
  await page.locator('#menu-game').waitFor();
  const mrow = await page.locator('#menu-game').boundingBox();
  const pop = await page.locator('.menu-pop').boundingBox();
  check(`${tag}: the menu item is >= 44 px and inside the screen`, mrow.height >= 43.5 && mrow.width >= 43.5 && mrow.y >= 0 && pop.y + pop.height <= (await page.evaluate(() => innerHeight)) + 0.5, JSON.stringify({ mrow, pop }));
  await page.locator('#menu-game').click();
  await page.locator('.game-export').waitFor();
  await page.waitForTimeout(250);
  g = await geo('.modal');
  check(`${tag}: editor dialog fits, all targets >= 44 px`, g.small.length === 0 && g.hidden.length === 0 && g.hit.length === 0 && g.noScroll && g.sw && g.n === 3, JSON.stringify(g));
  await shot(page, `${file}-editor-dialog.png`);
  await page.locator('.game-id').fill('Bad-Id');
  g = await geo('.modal');
  check(`${tag}: editor dialog with the error still fits`, g.small.length === 0 && g.hidden.length === 0 && g.noScroll && (await page.locator('.game-export .field-error').isVisible()), JSON.stringify(g));
  await shot(page, `${file}-editor-dialog-error.png`);
  check(`${tag}: no console errors`, errors.length === 0, errors.join(' | '));
  await browser.close();
}

async function charMenuShot() {
  const browser = await webkit.launch({ headless: true });
  const ctx = await browser.newContext({ ...devices['iPad Pro 11 landscape'] });
  await ctx.addInitScript(() => { try { localStorage.setItem('ps.onboarded', '1'); } catch { /* ignore */ } });
  const page = await ctx.newPage();
  await page.goto(`${base}/?test=1`);
  await page.waitForFunction(() => window.__ps, null, { timeout: 8000 });
  await page.evaluate(() => window.__ps.newProject({ kind: 'character', name: 'hero' }));
  await page.waitForFunction(() => document.body.dataset.screen === 'editor' && document.body.dataset.kind === 'character');
  await page.locator('#btn-menu').click();
  await page.locator('.menu-pop').waitFor();
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(OUT, 'char-menu.png') });
  await browser.close();
}

try {
  await run('chromium 1366x768', chromium, { viewport: { width: 1366, height: 768 } }, '7a-chromium.png', 'chromium');
  await run('webkit iPad Pro 11 landscape', webkit, { ...devices['iPad Pro 11 landscape'] }, '7a-webkit.png', 'webkit');
  await portrait();
  await charShots('webkit iPad Pro 11 landscape', webkit, { ...devices['iPad Pro 11 landscape'] }, 'char-landscape.png', 'char landscape');
  await charShots('webkit iPad Pro 11 portrait', webkit, { ...devices['iPad Pro 11'] }, 'char-portrait.png', 'char portrait');
  for (const [name, dev] of [['iPad Pro 11', devices['iPad Pro 11']], ['iPad Pro 11 landscape', devices['iPad Pro 11 landscape']]]) {
    await overlaySafe(`webkit ${name}`, webkit, { ...dev }, name);
    const mini = { ...dev, viewport: { width: dev.viewport.width > dev.viewport.height ? 1133 : 744, height: dev.viewport.width > dev.viewport.height ? 744 : 1133 } };
    // the owner's iPad (8th generation): 810x1080 / 1080x810, DPR 2, touch
    const ipad8 = { ...dev, viewport: { width: dev.viewport.width > dev.viewport.height ? 1080 : 810, height: dev.viewport.width > dev.viewport.height ? 810 : 1080 } };
    await overlaySafe(`webkit iPad 8 ${ipad8.viewport.width}x${ipad8.viewport.height}`, webkit, ipad8, `ipad8 ${ipad8.viewport.width}x${ipad8.viewport.height}`);
    await stripStable(`webkit iPad 8 ${ipad8.viewport.width}x${ipad8.viewport.height}`, webkit, ipad8, `strip ipad8 ${ipad8.viewport.width}x${ipad8.viewport.height}`);
    await stripStable(`webkit iPad mini-size ${mini.viewport.width}x${mini.viewport.height}`, webkit, mini, `strip mini ${mini.viewport.width}x${mini.viewport.height}`);
    await stripStable(`webkit iPad Pro 11 ${dev.viewport.width}x${dev.viewport.height}`, webkit, { ...dev }, `strip pro11 ${dev.viewport.width}x${dev.viewport.height}`);
    await overlaySafe(`webkit iPad mini-size ${mini.viewport.width}x${mini.viewport.height}`, webkit, mini, `mini ${mini.viewport.width}x${mini.viewport.height}`);
  }
  for (const dev of [devices['iPad Pro 11 landscape'], devices['iPad Pro 11']]) {
    const land = dev.viewport.width > dev.viewport.height;
    const mini = { ...dev, viewport: { width: land ? 1133 : 744, height: land ? 744 : 1133 } };
    await gridShots(`webkit iPad Pro 11 ${dev.viewport.width}x${dev.viewport.height}`, webkit, { ...dev }, `char-grid-pro11-${land ? 'landscape' : 'portrait'}.png`, `grid pro11 ${dev.viewport.width}x${dev.viewport.height}`);
    await gridShots(`webkit iPad mini-size ${mini.viewport.width}x${mini.viewport.height}`, webkit, mini, `char-grid-mini-${land ? 'landscape' : 'portrait'}.png`, `grid mini ${mini.viewport.width}x${mini.viewport.height}`);
    const ipad8 = { ...dev, viewport: { width: land ? 1080 : 810, height: land ? 810 : 1080 } };
    await gridShots(`webkit iPad 8 ${ipad8.viewport.width}x${ipad8.viewport.height}`, webkit, ipad8, land ? 'char-grid-landscape.png' : 'char-grid-portrait.png', `grid ipad8 ${ipad8.viewport.width}x${ipad8.viewport.height}`);
  }
  for (const dev of [devices['iPad Pro 11 landscape'], devices['iPad Pro 11']]) {
    const land = dev.viewport.width > dev.viewport.height;
    const ipad8 = { ...dev, viewport: { width: land ? 1080 : 810, height: land ? 810 : 1080 } };
    const mini = { ...dev, viewport: { width: land ? 1133 : 744, height: land ? 744 : 1133 } };
    const o = land ? 'landscape' : 'portrait';
    await homeSheetShots(`webkit iPad 8 ${o}`, webkit, ipad8, `home ipad8 ${o}`, `home-ipad8-${o}`);
    await homeSheetShots(`webkit iPad Pro 11 ${o}`, webkit, { ...dev }, `home pro11 ${o}`, `home-pro11-${o}`);
    await homeSheetShots(`webkit iPad mini-size ${o}`, webkit, mini, `home mini ${o}`, `home-mini-${o}`);
    await gameExportShots(`webkit iPad 8 ${o}`, webkit, ipad8, `game ipad8 ${o}`, `game-ipad8-${o}`);
    await gameExportShots(`webkit iPad Pro 11 ${o}`, webkit, { ...dev }, `game pro11 ${o}`, `game-pro11-${o}`);
    await gameExportShots(`webkit iPad mini-size ${o}`, webkit, mini, `game mini ${o}`, `game-mini-${o}`);
  }
  await charMenuShot();
  await sevenC('chromium 1366x768', chromium, { viewport: { width: 1366, height: 768 } }, 'chromium');
  await sevenC('webkit iPad Pro 11 landscape', webkit, { ...devices['iPad Pro 11 landscape'] }, 'webkit');
  await noStorage('chromium', chromium, { viewport: { width: 1366, height: 768 } }, 'chromium');
  await noStorage('webkit', webkit, { ...devices['iPad Pro 11 landscape'] }, 'webkit');
  await noStorage('webkit portrait', webkit, { ...devices['iPad Pro 11'] }, 'webkit-portrait');
} catch (e) {
  console.error(e);
  failures++;
} finally {
  await server.close();
}
console.log(failures ? `FAILED (${failures})` : 'ALL OK');
process.exit(failures ? 1 : 0);
