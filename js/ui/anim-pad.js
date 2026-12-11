// Direction pad (3x3) and the "linked direction" banner, both inside #anim-overlay (character docs only).
// The pad moves between directions (same pose, same frame index); the banner offers "draw this direction myself".
// Neither changes the doc directly: they call api.gotoFrame / api.runOp and re-render on update().
import { el } from './dom.js';
import { icon } from './icons.js';
import { TH } from './strings-th.js';
import { frameKey, parseFrameKey, linkSource, framesIn } from '../core/anim.js';
import { unlinkDir } from '../core/frame-ops.js';

// Screen layout of the pad, row by row; null is the empty centre cell.
const LAYOUT = [
  ['up_left', 'up', 'up_right'],
  ['left', null, 'right'],
  ['down_left', 'down', 'down_right'],
];
const ARROW = { up_left: 'arrowUL', up: 'up', up_right: 'arrowUR', left: 'left', right: 'right', down_left: 'arrowDL', down: 'down', down_right: 'arrowDR' };

export function mountDirPad(root, api) {
  const A = TH.anim;
  const pad = el('div', { class: 'dirpad', role: 'group', 'aria-label': A.dirPad });
  const buttons = {};
  for (const row of LAYOUT) {
    for (const dir of row) {
      if (!dir) { pad.append(el('span', { class: 'dp-gap', 'aria-hidden': 'true' })); continue; }
      const b = el('button', { class: 'dp-btn', type: 'button', 'data-dir': dir, 'aria-label': A.dirLabel(A.dirs[dir]), title: A.dirLabel(A.dirs[dir]), 'aria-pressed': 'false', onclick: () => go(dir) }, icon(ARROW[dir]));
      buttons[dir] = b;
      pad.append(b);
    }
  }

  const text = el('span', { class: 'lb-text' });
  const banner = el('div', { class: 'link-banner', role: 'status', hidden: true },
    text,
    el('button', { class: 'lb-btn', type: 'button', 'data-act': 'unlink', text: A.drawMyself, onclick: () => {
      const doc = api.getDoc();
      const dir = doc && parseFrameKey(doc.frame)?.dir;
      if (dir) api.runOp((d) => unlinkDir(d, dir));
    } }));
  root.append(pad, banner);

  function go(dir) {
    const doc = api.getDoc();
    const k = doc && parseFrameKey(doc.frame);
    if (!k || k.dir === dir) return;
    api.gotoFrame(frameKey(k.anim, dir, Math.min(k.index, framesIn(doc.sheet.template, k.anim) - 1)));
  }

  function update() {
    const doc = api.getDoc();
    if (!doc || doc.kind !== 'character') { banner.hidden = true; return; }
    const open = parseFrameKey(doc.frame).dir;
    for (const [dir, b] of Object.entries(buttons)) {
      b.setAttribute('aria-pressed', String(dir === open));
      const linked = linkSource(doc, dir) !== null;
      const mark = b.querySelector('.dp-mark');
      if (linked && !mark) b.append(el('span', { class: 'dp-mark', 'aria-hidden': 'true' }, icon('mirror')));
      else if (!linked && mark) mark.remove();
    }
    const src = linkSource(doc, open);
    banner.hidden = !src;
    if (src) text.textContent = A.linkedBanner(A.dirs[open], A.dirs[src]);
  }

  update();
  return { update };
}
