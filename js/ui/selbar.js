// Selection bar: the select tool's flip / rotate / delete / done buttons. It sits in its own layout
// row under the workspace (never over the canvas) and shows only while a selection exists.
import { el } from './dom.js';
import { icon } from './icons.js';
import { TH } from './strings-th.js';

// Height of the bar's layout row, in CSS px. Keep equal to #selbar { height } in app.css; the canvas
// reserves this much room while the bar is hidden so showing it never makes the canvas jump.
export const SELBAR_H = 60;

// api: { selectionApi, getCtx, syncView, notify(name), setShown(bool) }
export function mountSelbar(root, api) {
  const S = TH.selection;
  const { selectionApi } = api;
  root.setAttribute('role', 'toolbar');
  root.setAttribute('aria-label', S.bar);

  const size = el('span', { class: 'sel-size num11', 'aria-hidden': 'true' });
  const run = (fn) => () => {
    const res = fn(api.getCtx());
    if (res && res.blocked) api.notify('blocked:' + res.blocked);
    api.syncView();
  };
  const btn = (cls, ico, label, fn) => el('button', { class: `sbtn ${cls}`, type: 'button', 'aria-label': label, onclick: run(fn) },
    el('span', { class: 'sbtn-ico' }, icon(ico)), el('span', { class: 'sbtn-lbl', text: label }));

  root.append(
    size,
    btn('flip-h', 'flipH', S.flipH, selectionApi.selectionFlipH),
    btn('flip-v', 'flipV', S.flipV, selectionApi.selectionFlipV),
    btn('rotate', 'rotate', S.rotate, selectionApi.selectionRotate90),
    btn('del', 'trash', S.remove, selectionApi.deleteSelection),
    el('span', { class: 'spacer' }),
    // done = fold the floating pixels in (one undo step) and let go of the selection
    btn('done', 'check', S.done, selectionApi.clearSelection),
  );

  // called whenever the selection rectangle changes (null = no selection)
  let shown = false;
  function update(sel) {
    if (sel) size.textContent = S.size(sel.w, sel.h);
    if (!!sel === shown) return;
    shown = !!sel;
    root.hidden = !shown;
    api.setShown(shown); // layout changes only when it appears / disappears, not on every drag step
  }
  return { update };
}
