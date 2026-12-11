// First-run guide: three cards over a dimmed editor. Rune-teal accents only, system Thai 15 px,
// each card has a tiny looping pixel illustration built from CSS. Skippable, re-openable from the menu.
import { el } from './dom.js';
import { icon } from './icons.js';
import { TH } from './strings-th.js';

const KEY = 'ps.onboarded';

export function onboardingSeen() {
  try { return !!localStorage.getItem(KEY); } catch { return true; } // blocked storage: never nag
}
function markSeen() {
  try { localStorage.setItem(KEY, '1'); } catch { /* storage blocked */ }
}

// ---- illustrations (all CSS-animated; with reduced motion they sit in their finished pose) ----
function artPen() {
  // 8x5 grid, a zig-zag stroke "inked" cell by cell
  const path = [[0, 3], [1, 3], [2, 2], [3, 1], [4, 1], [5, 2], [6, 3], [7, 2]];
  const cells = path.map(([x, y], i) => el('i', { class: 'ob-ink', style: `left:${x * 16}px;top:${y * 16}px;animation-delay:${i * 150}ms` }));
  return el('div', { class: 'ob-art ob-art-pen', 'aria-hidden': 'true' }, el('div', { class: 'ob-grid' }, cells), el('span', { class: 'ob-pen' }, icon('pen')));
}
function artMove() {
  return el('div', { class: 'ob-art ob-art-move', 'aria-hidden': 'true' },
    el('div', { class: 'ob-frame' }, el('div', { class: 'ob-sheet' })),
    el('i', { class: 'ob-finger one' }),
    el('i', { class: 'ob-finger two a' }),
    el('i', { class: 'ob-finger two b' }));
}
function artTap() {
  const dots = (n, cls) => el('div', { class: `ob-taps ${cls}` }, Array.from({ length: n }, () => el('i', { class: 'ob-tap' })));
  return el('div', { class: 'ob-art ob-art-tap', 'aria-hidden': 'true' },
    el('div', { class: 'ob-half undo' }, dots(2, 'two'), el('span', { class: 'ob-ico' }, icon('undo'))),
    el('div', { class: 'ob-half redo' }, dots(3, 'three'), el('span', { class: 'ob-ico' }, icon('redo'))));
}
const ARTS = [artPen, artMove, artTap];

export function createOnboarding({ onClose } = {}) {
  const O = TH.onboarding;
  let root = null;
  let index = 0;
  let keyHandler = null;

  function close() {
    if (!root) return;
    root.remove();
    root = null;
    document.removeEventListener('keydown', keyHandler, true);
    markSeen();
    if (onClose) onClose();
  }

  function render() {
    const last = index === O.cards.length - 1;
    const dots = el('div', { class: 'ob-dots', role: 'img', 'aria-label': O.step(index + 1, O.cards.length) },
      O.cards.map((_, i) => el('i', { class: i === index ? 'on' : '' })));
    const skip = el('button', { class: 'obtn plain', type: 'button', text: O.skip });
    skip.addEventListener('click', close);
    const next = el('button', { class: 'obtn go', type: 'button', text: last ? O.start : O.next });
    next.addEventListener('click', () => { if (last) close(); else { index++; render(); } });
    const card = el('div', { class: 'ob-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': O.label },
      ARTS[index](),
      el('p', { class: 'ob-text', text: O.cards[index] }),
      dots,
      el('div', { class: 'ob-actions' }, last ? null : skip, next));
    root.replaceChildren(card);
    next.focus();
  }

  function show() {
    if (root) return;
    index = 0;
    root = el('div', { id: 'onboard', class: 'onboard' });
    document.body.appendChild(root);
    keyHandler = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if (e.key === 'Tab') {
        const f = [...root.querySelectorAll('button')];
        const i = f.indexOf(document.activeElement);
        f[(i + (e.shiftKey ? f.length - 1 : 1)) % f.length].focus();
        e.preventDefault();
      }
    };
    document.addEventListener('keydown', keyHandler, true);
    render();
  }

  return { show, close, isOpen: () => !!root };
}
