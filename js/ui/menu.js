// Menu popover: fit to screen, grids, finger drawing, stabilizer, sound, export, backup, restore, help.
import { el, dismissOnOutside } from './dom.js';
import { TH } from './strings-th.js';

export const DEFAULT_SETTINGS = { pixelGrid: true, tileGrid: 0, fingerDraw: false, stabilizer: 3, sound: true, onion: true, previewScale: 2, previewBox: false, previewFeet: true, previewX: null, previewY: null, previewCollapsed: false };
const KEY = 'ps.settings';

export function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { ...DEFAULT_SETTINGS, ...(s && typeof s === 'object' ? s : {}) };
  } catch { return { ...DEFAULT_SETTINGS }; }
}
export function saveSettings(settings) {
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* storage blocked */ }
}

export function mountMenu(api) {
  const M = TH.menu;
  const { settings } = api;
  let pop = null;
  let undismiss = null;
  let opener = null;

  const change = (key, value) => {
    settings[key] = value;
    saveSettings(settings);
    api.applySettings();
  };

  const toggleRow = (key, label) => {
    const b = el('button', { class: 'row-toggle', type: 'button', role: 'switch', 'aria-checked': String(!!settings[key]) },
      el('span', { class: 'row-label', text: label }),
      el('span', { class: 'switch', 'aria-hidden': 'true' }, el('i')),
      el('span', { class: 'row-state', text: settings[key] ? M.on : M.off }));
    b.addEventListener('click', () => {
      change(key, !settings[key]);
      b.setAttribute('aria-checked', String(!!settings[key]));
      b.querySelector('.row-state').textContent = settings[key] ? M.on : M.off;
    });
    return b;
  };

  function build() {
    const seg = (v, label) => el('button', { class: 'seg', type: 'button', 'data-tile': v, 'aria-pressed': String(settings.tileGrid === v), text: label });
    const segRow = el('div', { class: 'seg-row', role: 'group', 'aria-label': M.tileGrid }, seg(0, M.tileNone), seg(8, M.tile8), seg(16, M.tile16));
    segRow.addEventListener('click', (e) => {
      const b = e.target.closest('[data-tile]');
      if (!b) return;
      change('tileGrid', Number(b.dataset.tile));
      segRow.querySelectorAll('[data-tile]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    });
    const stabVal = el('span', { class: 'num', text: String(settings.stabilizer) });
    const stab = el('input', { type: 'range', min: '0', max: '10', step: '1', value: String(settings.stabilizer), class: 'stab', 'aria-label': M.stabilizer });
    stab.addEventListener('input', () => {
      stabVal.textContent = stab.value;
      change('stabilizer', Number(stab.value));
    });
    const row = (id, label, fn) => {
      const b = el('button', { class: 'row-btn', id, type: 'button', text: label });
      b.addEventListener('click', () => { close(); fn(); });
      return b;
    };
    // Character docs only: how the left-side directions are made. Choosing runs one undoable doc op.
    const dirRow = () => {
      const doc = api.getDoc && api.getDoc();
      if (!doc || doc.kind !== 'character') return null;
      const A = TH.anim;
      const dseg = (mode, label) => el('button', { class: 'seg', type: 'button', 'data-dirmode': mode, 'aria-pressed': String(doc.sheet.dirMode === mode), text: label });
      const g = el('div', { class: 'seg-row', role: 'group', 'aria-label': A.dirMode }, dseg('mirror', A.dirMirror), dseg('all8', A.dirAll8));
      g.addEventListener('click', (e) => {
        const b = e.target.closest('[data-dirmode]');
        if (!b) return;
        close();
        api.setDirMode(b.dataset.dirmode);
      });
      return el('div', { class: 'row-group' }, el('span', { class: 'row-label', text: A.dirMode }), g);
    };
    const isChar = !!(api.getDoc && api.getDoc() && api.getDoc().kind === 'character');
    const help = el('button', { class: 'row-btn', type: 'button', text: M.help });
    help.addEventListener('click', () => { close(); api.help(); });
    return el('div', { class: 'popover menu-pop', role: 'dialog', 'aria-label': TH.top.menu },
      toggleRow('pixelGrid', M.pixelGrid),
      el('div', { class: 'row-group' }, el('span', { class: 'row-label', text: M.tileGrid }), segRow),
      toggleRow('fingerDraw', M.fingerDraw),
      el('div', { class: 'row-group' }, el('span', { class: 'row-label', text: M.stabilizer }), el('div', { class: 'slider-row' }, stab, stabVal)),
      toggleRow('sound', M.sound),
      el('div', { class: 'row-sep' }),
      dirRow(),
      row('menu-fit', M.fit, () => api.fit()),
      row('menu-export', M.exportPng, () => api.exportPng()),
      isChar ? row('menu-game', M.exportGame, () => api.exportGame()) : null,
      row('menu-backup', M.backup, () => api.backup()),
      row('menu-restore', M.restore, () => api.restore()),
      help);
  }

  function close() {
    if (!pop) return;
    pop.remove();
    pop = null;
    if (undismiss) { undismiss(); undismiss = null; }
    if (opener) { opener.setAttribute('aria-expanded', 'false'); opener = null; }
  }

  function toggle(anchor) {
    if (pop) { close(); return; }
    opener = anchor;
    anchor.setAttribute('aria-expanded', 'true');
    pop = build();
    document.body.appendChild(pop);
    undismiss = dismissOnOutside(pop, close, [anchor]);
  }

  return { toggle, close, isOpen: () => !!pop };
}
