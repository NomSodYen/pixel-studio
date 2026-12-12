// Frame strip under the canvas (character docs only): pose buttons, thumbnails of the open pose and
// direction, frame buttons, onion switch, feet menu and the whole-sheet grid button.
// The strip never changes the doc itself: it calls api.gotoFrame / api.runOp and re-renders on update().
import { el, dismissOnOutside } from './dom.js';
import { onSwipe } from './swipe.js';
import { icon } from './icons.js';
import { TH } from './strings-th.js';
import { SHEET } from '../core/sheet-spec.js';
import { frameKey, parseFrameKey, framesIn, frameImage, isLinkedFrame, peekCel, isEmptyData } from '../core/anim.js';
import { copyPrevFrame, swapFrame, clearFrame, alignFeet } from '../core/frame-ops.js';

export function mountAnimStrip(root, api) {
  const A = TH.anim;
  root.setAttribute('role', 'toolbar');
  root.setAttribute('aria-label', A.strip);

  const poses = el('div', { class: 'fs-group fs-poses' });
  const thumbs = el('div', { class: 'fs-group fs-thumbs' });
  const ops = el('div', { class: 'fs-group fs-ops' });
  root.append(poses, thumbs, ops);

  const opBtn = (op, label, ico, fn) => el('button', { class: 'fs-btn', type: 'button', 'data-op': op, 'aria-label': label, title: label, onclick: fn }, icon(ico), el('span', { class: 'fs-lbl', text: A.short[op] }));
  const bCopy = opBtn('copy', A.copyPrev, 'copy', () => api.runOp(copyPrevFrame));
  const bLeft = opBtn('swapL', A.swapLeft, 'left', () => api.runOp((d) => swapFrame(d, -1)));
  const bRight = opBtn('swapR', A.swapRight, 'right', () => api.runOp((d) => swapFrame(d, 1)));
  const bClear = opBtn('clear', A.clear, 'trash', () => api.runOp(clearFrame));
  const bOnion = el('button', { class: 'fs-btn fs-onion onion-sw', type: 'button', role: 'switch', 'aria-label': A.onion, title: A.onion, onclick: () => {
    api.settings.onion = !api.settings.onion;
    api.saveSettings();
    update();
  } }, icon('onion'), el('span', { class: 'fs-lbl', text: A.short.onion }));
  const bFeet = el('button', { class: 'fs-feet feet-btn', type: 'button', 'aria-haspopup': 'true', 'aria-expanded': 'false', text: A.feet, onclick: () => toggleFeet() });
  const bGrid = el('button', { class: 'fs-btn grid-btn', type: 'button', 'aria-label': A.grid, title: A.grid, onclick: () => api.openGrid() }, icon('grid'), el('span', { class: 'fs-lbl', text: A.short.grid }));
  // an upward swipe anywhere on the strip opens the whole-sheet grid too
  onSwipe(root, 'up', () => { closeFeet(); api.openGrid(); });
  ops.append(bCopy, bLeft, bRight, bClear, bFeet, bOnion, bGrid);

  // ---- feet popover (opens above the strip) ----
  let pop = null;
  let undismiss = null;
  function closeFeet() {
    if (pop) { pop.remove(); pop = null; }
    if (undismiss) { undismiss(); undismiss = null; }
    bFeet.setAttribute('aria-expanded', 'false');
  }
  function toggleFeet() {
    if (pop) { closeFeet(); return; }
    const choose = (wholePose) => { closeFeet(); api.runOp((d) => alignFeet(d, { wholePose })); };
    const item = (kind, label, whole) => el('button', { class: 'pop-item', type: 'button', 'data-feet': kind, text: label, onclick: () => choose(whole) });
    const r = bFeet.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left, window.innerWidth - 208));
    pop = el('div', { class: 'popover feet-pop', role: 'menu', style: `left:${left}px;bottom:${window.innerHeight - r.top + 6}px` },
      item('frame', A.feetFrame, false), item('pose', A.feetPose, true));
    document.body.appendChild(pop);
    bFeet.setAttribute('aria-expanded', 'true');
    undismiss = dismissOnOutside(pop, closeFeet, [bFeet]);
  }

  // ---- thumbnails ----
  function drawThumb(doc, key) {
    const img = frameImage(doc, key);
    const tmp = document.createElement('canvas');
    tmp.width = doc.w; tmp.height = doc.h;
    tmp.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data.buffer.slice(0)), doc.w, doc.h), 0, 0);
    const c = el('canvas', { width: String(doc.w * 2), height: String(doc.h * 2), 'aria-hidden': 'true' });
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    g.drawImage(tmp, 0, 0, doc.w * 2, doc.h * 2);
    return c;
  }

  const isEmptyFrame = (doc) => doc.layers.every((L) => { const c = peekCel(L, doc.frame); return !c || isEmptyData(c.data); });

  function update() {
    const doc = api.getDoc();
    if (!doc || doc.kind !== 'character') { closeFeet(); return; }
    const k = parseFrameKey(doc.frame);
    const template = doc.sheet.template;
    const count = framesIn(template, k.anim);

    poses.replaceChildren(...SHEET.anims.map((anim) => {
      const name = A.poses[anim];
      const n = framesIn(template, anim);
      return el('button', { class: 'fs-pose', type: 'button', 'data-pose': anim, 'aria-pressed': String(anim === k.anim), 'aria-label': A.pose(name, n),
        onclick: () => api.gotoFrame(frameKey(anim, k.dir, 0)) },
        el('span', { text: name }), el('span', { class: 'num', text: String(n) }));
    }));

    const thumbBtns = [];
    for (let i = 0; i < count; i++) {
      const key = frameKey(k.anim, k.dir, i);
      thumbBtns.push(el('button', { class: 'fs-thumb', type: 'button', 'data-frame': key, 'aria-pressed': String(i === k.index), 'aria-label': A.frame(i + 1),
        onclick: () => api.gotoFrame(key) }, drawThumb(doc, key), el('span', { class: 'num', text: String(i + 1) })));
    }
    const keep = thumbs.scrollLeft;
    thumbs.replaceChildren(...thumbBtns);
    thumbs.scrollLeft = keep;
    // the open frame's thumbnail is always fully visible (the group scrolls sideways when frames do not fit)
    const cur = thumbBtns[k.index];
    if (cur) {
      const g = thumbs.getBoundingClientRect(), t = cur.getBoundingClientRect();
      if (t.left < g.left) thumbs.scrollLeft -= g.left - t.left;
      else if (t.right > g.right) thumbs.scrollLeft += t.right - g.right;
    }

    // a button is disabled exactly when its op would be blocked
    const linked = isLinkedFrame(doc, doc.frame);
    bCopy.disabled = linked || k.index === 0;
    bLeft.disabled = linked || k.index === 0;
    bRight.disabled = linked || k.index >= count - 1;
    bClear.disabled = linked || isEmptyFrame(doc);
    bFeet.disabled = linked;
    bOnion.setAttribute('aria-pressed', String(!!api.settings.onion));
    bOnion.setAttribute('aria-checked', String(!!api.settings.onion));
    if (linked) closeFeet();
  }

  // The strip's height feeds the layers drawer (it must stop above the strip).
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => document.body.style.setProperty('--strip-h', `${root.offsetHeight}px`)).observe(root);
  }

  update();
  return { update, closeFeet };
}
