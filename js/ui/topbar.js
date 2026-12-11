// Top bar: home, project name (tap to rename) + size, undo, redo, layers toggle, menu.
import { el } from './dom.js';
import { icon } from './icons.js';
import { TH } from './strings-th.js';

export function mountTopbar(root, api) {
  const T = TH.top;
  const ibtn = (id, ico, label, fn) => el('button', { class: 'tbtn', id, type: 'button', 'aria-label': label, onclick: fn }, icon(ico));

  const home = ibtn('btn-home', 'home', T.home, () => api.goHome());
  const nameBtn = el('button', { class: 'proj-name', type: 'button', 'aria-label': T.rename, text: api.doc.name });
  const size = el('span', { class: 'proj-size', text: `${api.doc.w}×${api.doc.h}` });
  const undo = ibtn('btn-undo', 'undo', T.undo, () => api.undo());
  const redo = ibtn('btn-redo', 'redo', T.redo, () => api.redo());
  const layers = ibtn('btn-layers', 'layers', T.layers, () => api.toggleLayers());
  layers.setAttribute('aria-expanded', 'false');
  layers.setAttribute('aria-controls', 'drawer');
  const menu = ibtn('btn-menu', 'menu', T.menu, () => api.toggleMenu(menu));
  menu.setAttribute('aria-haspopup', 'dialog');
  const titleBox = el('div', { class: 'proj' }, nameBtn, size);
  root.append(home, titleBox, el('span', { class: 'spacer' }), undo, redo, layers, menu);

  nameBtn.addEventListener('click', () => {
    const input = el('input', { class: 'proj-edit', type: 'text', value: api.doc.name, maxlength: '32', 'aria-label': T.rename });
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      const v = input.value.trim();
      if (commit && v) api.doc.name = v;
      nameBtn.textContent = api.doc.name;
      input.replaceWith(nameBtn);
      if (commit) api.emitAction('rename');
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
    nameBtn.replaceWith(input);
    input.focus();
    input.select();
  });

  function refresh() {
    undo.disabled = !api.history.canUndo;
    redo.disabled = !api.history.canRedo;
    nameBtn.textContent = api.doc.name;
    size.textContent = `${api.doc.w}×${api.doc.h}`;
  }
  document.addEventListener('ps-action', (e) => {
    if (e.detail === 'history' || e.detail === 'undo' || e.detail === 'redo' || e.detail === 'project-open') refresh();
    if (e.detail === 'layers-toggle') layers.setAttribute('aria-expanded', String(api.layersOpen()));
  });
  refresh();
  return { refresh };
}
