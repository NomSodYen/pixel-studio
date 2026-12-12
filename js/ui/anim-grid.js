// Whole-sheet grid (character docs only): a sheet that slides up over the lower half of the screen and shows
// every frame of the character at once. Rows are the 8 directions in game order, columns are the frames
// grouped by pose. A tap on a cell opens that frame. It never changes the doc: it calls api.gotoFrame and
// repaints on update() (called on 'frame', 'history' and 'project-open').
// The cells are built once per doc and template and then only repainted, so a refresh stays cheap.
import { el } from './dom.js';
import { icon } from './icons.js';
import { TH } from './strings-th.js';
import { SHEET } from '../core/sheet-spec.js';
import { framesIn, frameKey, frameKeys, frameImage, cellState, isCharacter } from '../core/anim.js';
import { onSwipe } from './swipe.js';

const STATES = ['empty', 'drawn', 'draft', 'mirrored'];

export function mountAnimGrid(root, api) {
  const A = TH.anim;
  const state = { open: false, built: '', cur: '', cells: new Map(), shown: new Map() };

  const closeBtn = el('button', { class: 'ag-close', type: 'button', 'aria-label': A.gridClose, title: A.gridClose, onclick: () => close() }, icon('close'));
  const head = el('div', { class: 'ag-head', title: A.gridHandle },
    el('span', { class: 'ag-grabber', 'aria-hidden': 'true' }),
    el('span', { class: 'ag-title', text: A.grid }));
  const table = el('div', { class: 'ag-table', role: 'group', 'aria-label': A.grid });
  const scroll = el('div', { class: 'ag-scroll' }, table);
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', A.grid);
  root.hidden = true;
  root.append(el('div', { class: 'ag-bar' }, head, closeBtn), scroll);

  // a downward swipe on the handle closes the sheet
  onSwipe(head, 'down', () => close());

  function build(doc) {
    const template = doc.sheet.template;
    const keys = frameKeys(template);
    state.cells = new Map();
    state.shown = new Map();
    const cols = SHEET.anims.reduce((n, a) => n + framesIn(template, a), 0);
    table.style.gridTemplateColumns = `56px ${SHEET.anims.map((a) => `48px repeat(${framesIn(template, a) - 1}, 44px)`).join(' ')}`; // a pose's first column is 4 px wider: the gap between poses
    const kids = [el('span', { class: 'ag-corner', 'aria-hidden': 'true' })];
    for (const anim of SHEET.anims) {
      const n = framesIn(template, anim);
      kids.push(el('span', { class: 'ag-pose', style: `grid-column: span ${n}` }, A.poses[anim], el('span', { class: 'num', text: ` ${n}` })));
    }
    const perRow = cols;
    SHEET.dirs.forEach((dir, row) => {
      kids.push(el('span', { class: 'ag-row-label', text: A.dirs[dir] }));
      for (const anim of SHEET.anims) {
        for (let i = 0; i < framesIn(template, anim); i++) {
          const key = frameKey(anim, dir, i);
          const canvas = el('canvas', { width: '32', height: '32', 'aria-hidden': 'true' });
          const cell = el('button', { class: `cell${i === 0 ? ' pose-start' : ''}`, type: 'button', 'data-frame': key, onclick: () => pick(key) }, canvas, el('span', { class: 'ag-mark', 'aria-hidden': 'true' }, icon('mirror')));
          state.cells.set(key, { cell, canvas, ctx: canvas.getContext('2d') });
          kids.push(cell);
        }
      }
    });
    if (keys.length !== state.cells.size || perRow * SHEET.dirs.length !== keys.length) throw new Error('grid layout does not match the frame list');
    table.replaceChildren(...kids);
  }

  function paint(doc, key, slot, st) {
    if (st === 'empty') { slot.ctx.clearRect(0, 0, 32, 32); return; }
    const img = frameImage(doc, key);
    slot.ctx.putImageData(new ImageData(new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.data.byteLength), 32, 32), 0, 0);
  }

  function markCurrent(doc) {
    for (const key of [state.cur, doc.frame]) {
      const slot = state.cells.get(key);
      if (!slot) continue;
      const cur = key === doc.frame;
      slot.cell.classList.toggle('is-current', cur);
      slot.cell.setAttribute('aria-current', String(cur));
      const was = state.shown.get(key);
      if (was) was.cur = cur;
    }
    state.cur = doc.frame;
  }

  // why = the ps-action name. 'frame' never changes pixels, so it only moves the current mark.
  function update(why) {
    const doc = api.getDoc();
    if (!doc || !isCharacter(doc)) { close(); return; }
    if (!state.open) return;
    const id = `${doc.id}|${doc.sheet.template}`;
    if (why === 'frame' && state.built === id) { markCurrent(doc); return; }
    if (state.built !== id) { build(doc); state.built = id; }
    state.cur = doc.frame;
    for (const [key, slot] of state.cells) {
      const st = cellState(doc, key);
      const cur = key === doc.frame;
      const was = state.shown.get(key);
      if (!was || was.st !== st) {
        slot.cell.classList.remove(...STATES.map((s) => `is-${s}`));
        slot.cell.classList.add(`is-${st}`);
        const k = key.split('/');
        slot.cell.setAttribute('aria-label', A.gridCell(A.poses[k[0]], A.dirs[k[1]], Number(k[2]) + 1, A.gridState[st]));
      }
      if (!was || was.cur !== cur) {
        slot.cell.classList.toggle('is-current', cur);
        slot.cell.setAttribute('aria-current', String(cur));
      }
      paint(doc, key, slot, st);
      state.shown.set(key, { st, cur });
    }
  }

  function centreCurrent() {
    const doc = api.getDoc();
    const slot = doc && state.cells.get(doc.frame);
    if (!slot) return;
    const c = slot.cell;
    scroll.scrollLeft = c.offsetLeft - (scroll.clientWidth - c.offsetWidth) / 2;
    scroll.scrollTop = c.offsetTop - (scroll.clientHeight - c.offsetHeight) / 2;
  }

  function open() {
    const doc = api.getDoc();
    if (state.open || !doc || !isCharacter(doc)) return;
    state.open = true;
    root.hidden = false;
    document.addEventListener('keydown', onKey);
    update();
    centreCurrent();
  }

  function close() {
    if (!state.open) return;
    state.open = false;
    root.hidden = true;
    document.removeEventListener('keydown', onKey);
  }

  function onKey(e) { if (e.key === 'Escape') close(); }

  function pick(key) {
    close(); // first, so the 'frame' event does not refresh a sheet that is going away
    api.gotoFrame(key);
  }

  return { open, close, update, isOpen: () => state.open };
}
