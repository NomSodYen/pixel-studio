// Layers drawer: list (top = highest layer), per-layer eye/lock/rename, opacity, add/remove/move.
// Every change is a doc.js op + history.push, so it is undoable.
import { el } from './dom.js';
import { icon } from './icons.js';
import { TH } from './strings-th.js';
import { addLayer, removeLayer, moveLayer, setLayerProp } from '../core/doc.js';

export function mountLayers(root, api) {
  const { view } = api;
  const L = TH.layers;
  let startOpacity = null;

  const list = el('ul', { class: 'layer-list' });
  const slider = el('input', { type: 'range', min: '0', max: '100', step: '1', class: 'opacity', 'aria-label': L.opacity });
  const sliderVal = el('span', { class: 'num', text: '100' });
  const btn = (cls, label, ico, fn) => el('button', { class: `lbtn ${cls}`, type: 'button', onclick: fn }, icon(ico), el('span', { text: label }));
  const bAdd = btn('add', L.add, 'plus', () => run(() => addLayer(api.doc)));
  const bDel = btn('del', L.remove, 'trash', () => run(() => removeLayer(api.doc, api.doc.active)));
  const bUp = btn('up', L.up, 'up', () => run(() => moveLayer(api.doc, api.doc.active, api.doc.active + 1)));
  const bDown = btn('down', L.down, 'down', () => run(() => moveLayer(api.doc, api.doc.active, api.doc.active - 1)));
  const controls = el('div', { class: 'layer-controls' },
    el('label', { class: 'opacity-row' }, el('span', { text: L.opacity }), slider, sliderVal),
    el('div', { class: 'lbtns' }, bAdd, bDel, bUp, bDown));
  root.append(el('h2', { class: 'drawer-title', text: L.title }), list, controls);

  function push(patch) {
    if (patch) api.history.push(patch); // onChange re-renders and redraws
  }
  // structural ops: fold a floating selection back first, then apply the op
  function run(op) {
    api.commitPending();
    push(op());
  }

  function selectLayer(i) {
    if (i === api.doc.active) return;
    api.commitPending();
    api.doc.active = i;
    view.markDirty();
    api.emitAction('layer');
  }

  function thumb(layer) {
    const c = el('canvas', { class: 'thumb', width: '48', height: '48' });
    const g = c.getContext('2d');
    const img = layer.img;
    const off = document.createElement('canvas');
    off.width = img.w; off.height = img.h;
    off.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data.buffer.slice(0)), img.w, img.h), 0, 0);
    g.imageSmoothingEnabled = false;
    const s = Math.min(48 / img.w, 48 / img.h);
    const dw = Math.round(img.w * s), dh = Math.round(img.h * s);
    g.drawImage(off, Math.floor((48 - dw) / 2), Math.floor((48 - dh) / 2), dw, dh);
    return c;
  }

  function startRename(nameEl, layer, index) {
    const input = el('input', { class: 'name-edit', type: 'text', value: layer.name, maxlength: '24', 'aria-label': L.rename });
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      const v = input.value.trim();
      if (commit && v && v !== layer.name) run(() => setLayerProp(api.doc, index, 'name', v));
      else render();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
    nameEl.replaceWith(input);
    input.focus();
    input.select();
  }

  function render() {
    list.replaceChildren();
    for (let i = api.doc.layers.length - 1; i >= 0; i--) {
      const layer = api.doc.layers[i];
      const active = i === api.doc.active;
      const name = el('button', { class: 'lname', type: 'button', 'aria-label': `${L.rename}: ${layer.name}`, text: layer.name });
      name.addEventListener('click', (e) => {
        e.stopPropagation();
        if (i !== api.doc.active) selectLayer(i);
        else startRename(name, layer, i);
      });
      const eye = el('button', { class: 'ibtn eye', type: 'button', 'aria-pressed': String(layer.visible), 'aria-label': layer.visible ? L.hide : L.show },
        icon(layer.visible ? 'eye' : 'eye-off'));
      eye.addEventListener('click', (e) => { e.stopPropagation(); run(() => setLayerProp(api.doc, i, 'visible', !layer.visible)); });
      const lock = el('button', { class: 'ibtn lock', type: 'button', 'aria-pressed': String(layer.locked), 'aria-label': layer.locked ? L.unlock : L.lock },
        icon(layer.locked ? 'lock' : 'unlock'));
      lock.addEventListener('click', (e) => { e.stopPropagation(); run(() => setLayerProp(api.doc, i, 'locked', !layer.locked)); });
      const row = el('li', { class: `layer-row${active ? ' active' : ''}${layer.visible ? '' : ' dim'}`, 'data-index': i },
        el('span', { class: 'thumb-wrap' }, thumb(layer)), name, eye, lock);
      row.addEventListener('click', () => selectLayer(i));
      list.append(row);
    }
    const layer = api.doc.layers[api.doc.active];
    const pct = Math.round(layer.opacity * 100);
    slider.value = String(pct);
    sliderVal.textContent = String(pct);
    bDel.disabled = api.doc.layers.length <= 1;
    bUp.disabled = api.doc.active >= api.doc.layers.length - 1;
    bDown.disabled = api.doc.active <= 0;
  }

  // live preview while dragging, one history step on release
  slider.addEventListener('input', () => {
    const layer = api.doc.layers[api.doc.active];
    if (startOpacity === null) { api.commitPending(); startOpacity = layer.opacity; }
    layer.opacity = Number(slider.value) / 100;
    sliderVal.textContent = slider.value;
    view.markDirty();
  });
  slider.addEventListener('change', () => {
    const layer = api.doc.layers[api.doc.active];
    const after = Number(slider.value) / 100;
    if (startOpacity !== null) layer.opacity = startOpacity;
    startOpacity = null;
    run(() => setLayerProp(api.doc, api.doc.active, 'opacity', after));
    view.markDirty();
    render();
  });

  document.addEventListener('ps-action', (e) => { if (e.detail === 'history' || e.detail === 'layer' || e.detail === 'frame' || e.detail === 'project-open') render(); });
  render();
  return { render };
}
