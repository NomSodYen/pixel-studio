// Left toolbar: 7 tiles. รูปทรง opens a popover (line / rect / ellipse + solid/outline).
import { el, dismissOnOutside } from './dom.js';
import { icon } from './icons.js';
import { TH } from './strings-th.js';

const SHAPES = ['line', 'rect', 'ellipse'];
const TILES = ['pen', 'eraser', 'fill', 'picker', 'shapes', 'select', 'mirror'];

export function mountToolbar(root, api) {
  const { state } = api;
  let lastShape = 'rect';
  const tiles = {};
  let pop = null;
  let undismiss = null;

  const tile = (id, iconName, onTap) => {
    const b = el('button', { class: 'tile', type: 'button', 'data-tool': id, 'aria-label': TH.tools[id] },
      el('span', { class: 'tile-ico' }, icon(iconName)),
      el('span', { class: 'tile-lbl', text: TH.tools[id] }));
    b.addEventListener('click', onTap);
    tiles[id] = b;
    return b;
  };

  const closePop = () => {
    if (pop) { pop.remove(); pop = null; }
    if (undismiss) { undismiss(); undismiss = null; }
    tiles.shapes.setAttribute('aria-expanded', 'false');
  };

  function openPop() {
    closePop();
    const r = tiles.shapes.getBoundingClientRect();
    const shapeBtn = (s) => el('button', { class: 'pop-item', type: 'button', 'data-shape': s, 'aria-pressed': String(state.toolId === s) },
      icon(s), el('span', { text: TH.shapes[s] }));
    const fillBtn = (filled) => el('button', { class: 'seg', type: 'button', 'data-filled': String(filled), 'aria-pressed': String(state.filled === filled), text: filled ? TH.shapes.solid : TH.shapes.outline });
    pop = el('div', { class: 'popover shapes-pop', role: 'menu', style: `left:${r.right + 8}px;top:${r.top}px` },
      SHAPES.map(shapeBtn),
      el('div', { class: 'seg-row', role: 'group', 'aria-label': TH.shapes.fillMode }, fillBtn(true), fillBtn(false)));
    pop.addEventListener('click', (e) => {
      const s = e.target.closest('[data-shape]');
      const f = e.target.closest('[data-filled]');
      if (s) { api.setTool(s.dataset.shape); closePop(); }
      else if (f) {
        state.filled = f.dataset.filled === 'true';
        pop.querySelectorAll('[data-filled]').forEach((b) => b.setAttribute('aria-pressed', String(b === f)));
        document.dispatchEvent(new CustomEvent('ps-action', { detail: 'filled' }));
      }
    });
    document.body.appendChild(pop);
    tiles.shapes.setAttribute('aria-expanded', 'true');
    undismiss = dismissOnOutside(pop, closePop, [tiles.shapes]);
  }

  for (const id of TILES) {
    if (id === 'shapes') {
      root.append(tile(id, lastShape, () => {
        if (pop) { closePop(); return; }
        if (!SHAPES.includes(state.toolId)) api.setTool(lastShape);
        openPop();
      }));
    } else if (id === 'mirror') {
      root.append(tile(id, 'mirror', () => api.setMirror(!state.mirror)));
    } else {
      root.append(tile(id, id, () => api.setTool(id)));
    }
  }
  tiles.shapes.setAttribute('aria-haspopup', 'menu');

  function refresh() {
    if (SHAPES.includes(state.toolId) && state.toolId !== lastShape) {
      lastShape = state.toolId;
      tiles.shapes.querySelector('.tile-ico').replaceChildren(icon(lastShape));
    }
    for (const id of TILES) {
      if (id === 'mirror') continue;
      const active = id === 'shapes' ? SHAPES.includes(state.toolId) : state.toolId === id;
      tiles[id].classList.toggle('active', active);
      tiles[id].setAttribute('aria-pressed', String(active));
    }
    tiles.mirror.classList.toggle('active', state.mirror);
    tiles.mirror.setAttribute('aria-pressed', String(state.mirror));
    if (pop && !SHAPES.includes(state.toolId)) closePop();
    if (pop) {
      pop.querySelectorAll('[data-shape]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.shape === state.toolId)));
    }
  }
  document.addEventListener('ps-action', (e) => {
    if (e.detail === 'mirror' || e.detail.startsWith('tool:')) refresh();
  });
  refresh();
  return { refresh, closePop };
}
