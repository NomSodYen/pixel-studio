// Loop preview (character docs only): a small floating panel inside #anim-overlay that plays the open pose
// and direction as an animation at the template's fps, so the motion can be checked while drawing.
// It never changes the doc: it reads frames through frameImage (visible layers, opacity ignored: the same
// look as the game export) and re-reads them on update() (called on 'frame', 'history' and 'project-open').
import { el } from './dom.js';
import { TH } from './strings-th.js';
import { SHEET } from '../core/sheet-spec.js';
import { parseFrameKey, poseKeys, frameImage, isCharacter } from '../core/anim.js';
import { opaqueBounds } from '../core/frame-ops.js';

const F = 32; // character frames are always 32x32
const HOLD_MS = 500; // a pose that does not loop holds its last frame this long, then restarts
const SCALES = [1, 2, 3];
const FEET = SHEET.origin; // [16, 29]

export function mountAnimPreview(root, api) {
  const P = TH.anim.preview;
  const settings = api.settings;
  const state = { index: 0, ticks: 0, playing: false, scale: SCALES.includes(settings.previewScale) ? settings.previewScale : 2 };

  const img = el('canvas', { class: 'ap-img', width: F, height: F, 'aria-hidden': 'true' });
  const over = el('canvas', { class: 'ap-over', 'aria-hidden': 'true' });
  const stage = el('div', { class: 'ap-stage' }, img, over);
  const btn = (act, label, tip, fn, extra = {}) => el('button', { class: 'ap-btn', type: 'button', 'data-act': act, 'aria-label': tip, title: tip, onclick: fn, ...extra }, label);
  const bScale = btn('scale', '', '', () => {
    state.scale = SCALES[state.scale % SCALES.length]; // 1 -> 2 -> 3 -> 1
    settings.previewScale = state.scale;
    api.saveSettings();
    sync();
    render();
  });
  const bBox = btn('box', P.box, P.boxTip, () => toggle('previewBox'), { role: 'switch' });
  const bFeet = btn('feet', P.feet, P.feetTip, () => toggle('previewFeet'), { role: 'switch' });
  const bCollapse = btn('collapse', P.collapse, P.collapseTip, () => setCollapsed(true));
  const bExpand = el('button', { class: 'ap-chip', type: 'button', 'data-act': 'expand', 'aria-label': P.expandTip, title: P.expandTip, text: P.expand, onclick: () => setCollapsed(false) });
  const head = el('div', { class: 'ap-head' }, el('span', { class: 'ap-title', text: P.title }));
  const panel = el('div', { class: 'anim-preview', role: 'group', 'aria-label': P.panel },
    head,
    el('div', { class: 'ap-body' }, stage, el('div', { class: 'ap-btns' }, bScale, bBox, bFeet, bCollapse)),
    bExpand);
  root.append(panel);

  const ctx = img.getContext('2d');
  const octx = over.getContext('2d');
  const cache = new Map(); // frame key -> { data: ImageData, bounds } until the next update()
  let keys = [];
  let spec = SHEET.templates.human.idle;
  let poseId = '';
  let timer = null;

  function toggle(key) {
    settings[key] = !settings[key];
    api.saveSettings();
    sync();
    render();
  }
  function setCollapsed(on) {
    settings.previewCollapsed = on;
    api.saveSettings();
    sync();
    place();
    update();
  }

  // Buttons, collapsed state and the canvas size follow the settings.
  function sync() {
    const s = state.scale;
    for (const c of [img, over]) { c.style.width = `${F * s}px`; c.style.height = `${F * s}px`; }
    over.width = F * s;
    over.height = F * s;
    bScale.textContent = P.scale(s);
    bScale.setAttribute('aria-label', P.scaleTip(s));
    bScale.title = P.scaleTip(s);
    bBox.setAttribute('aria-pressed', String(!!settings.previewBox));
    bBox.setAttribute('aria-checked', String(!!settings.previewBox));
    bFeet.setAttribute('aria-pressed', String(!!settings.previewFeet));
    bFeet.setAttribute('aria-checked', String(!!settings.previewFeet));
    panel.classList.toggle('collapsed', !!settings.previewCollapsed);
  }

  // Default corner (CSS) until the owner drags it; a saved position is kept inside the overlay.
  function place() {
    if (settings.previewX == null || settings.previewY == null) { panel.style.left = ''; panel.style.top = ''; return; }
    const W = root.clientWidth, H = root.clientHeight;
    const w = panel.offsetWidth, h = panel.offsetHeight;
    const x = W ? Math.max(0, Math.min(settings.previewX, W - w)) : settings.previewX;
    const y = H ? Math.max(0, Math.min(settings.previewY, H - h)) : settings.previewY;
    panel.style.left = `${x}px`;
    panel.style.top = `${y}px`;
  }

  let drag = null;
  const startDrag = (e) => {
    if (e.button > 0) return;
    const o = root.getBoundingClientRect(), p = panel.getBoundingClientRect();
    drag = { id: e.pointerId, dx: e.clientX - p.left, dy: e.clientY - p.top, ox: o.left, oy: o.top, moved: false, sx: e.clientX, sy: e.clientY };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    e.preventDefault();
  };
  const moveDrag = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 4) return; // a tap stays a tap
    drag.moved = true;
    settings.previewX = Math.round(Math.max(0, Math.min(e.clientX - drag.dx - drag.ox, root.clientWidth - panel.offsetWidth)));
    settings.previewY = Math.round(Math.max(0, Math.min(e.clientY - drag.dy - drag.oy, root.clientHeight - panel.offsetHeight)));
    place();
  };
  const endDrag = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const moved = drag.moved;
    drag = null;
    if (moved) api.saveSettings();
  };
  // the header and the 96x96 picture both drag the panel (the header alone is shorter than 44 px)
  for (const h of [head, stage]) {
    h.addEventListener('pointerdown', startDrag);
    h.addEventListener('pointermove', moveDrag);
    h.addEventListener('pointerup', endDrag);
    h.addEventListener('pointercancel', endDrag);
  }
  window.addEventListener('resize', place);

  function frameAt(key) {
    let e = cache.get(key);
    if (!e) {
      const doc = api.getDoc();
      const im = frameImage(doc, key);
      e = { data: new ImageData(new Uint8ClampedArray(im.data.buffer.slice(0)), im.w, im.h), bounds: opaqueBounds(im) };
      cache.set(key, e);
    }
    return e;
  }

  function render() {
    if (!keys.length || settings.previewCollapsed || panel.offsetParent === null) return;
    const e = frameAt(keys[state.index]);
    ctx.putImageData(e.data, 0, 0);
    const s = state.scale;
    octx.clearRect(0, 0, over.width, over.height);
    octx.lineWidth = 1;
    if (settings.previewBox && e.bounds) {
      const { minX, minY, maxX, maxY } = e.bounds;
      octx.strokeStyle = '#f2b33d';
      octx.strokeRect(minX * s + 0.5, minY * s + 0.5, (maxX - minX + 1) * s - 1, (maxY - minY + 1) * s - 1);
    }
    if (settings.previewFeet) {
      const cx = Math.floor((FEET[0] + 0.5) * s) + 0.5, cy = Math.floor((FEET[1] + 0.5) * s) + 0.5, r = 2 * s + 2;
      octx.strokeStyle = '#52d6c4';
      octx.beginPath();
      octx.moveTo(cx - r, cy); octx.lineTo(cx + r, cy);
      octx.moveTo(cx, cy - r); octx.lineTo(cx, cy + r);
      octx.stroke();
    }
  }

  const shouldRun = () => !document.hidden && !settings.previewCollapsed && panel.offsetParent !== null && isCharacter(api.getDoc()) && keys.length > 0;
  function stop() {
    if (timer) clearTimeout(timer);
    timer = null;
    state.playing = false;
  }
  function schedule() {
    if (timer) return;
    if (!shouldRun()) { state.playing = false; return; }
    state.playing = true;
    const hold = state.index >= keys.length - 1 && !spec.loop;
    timer = setTimeout(step, hold ? HOLD_MS : 1000 / spec.fps);
  }
  function step() {
    timer = null;
    if (!shouldRun()) { state.playing = false; return; }
    state.index = (state.index + 1) % keys.length;
    state.ticks++;
    render();
    schedule();
  }

  function update() {
    cache.clear();
    const doc = api.getDoc();
    const k = doc && isCharacter(doc) ? parseFrameKey(doc.frame) : null;
    if (!k) { keys = []; stop(); return; }
    const id = `${doc.sheet.template}/${k.anim}/${k.dir}`;
    if (id !== poseId) { poseId = id; state.index = 0; stop(); }
    keys = poseKeys(doc.sheet.template, k.anim, k.dir);
    spec = SHEET.templates[doc.sheet.template][k.anim];
    if (state.index >= keys.length) state.index = 0;
    sync();
    place();
    render();
    schedule();
  }

  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); else update(); });
  sync();
  return { update, state };
}
