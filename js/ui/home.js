// Home: project cards, the new-canvas sheet, rename / duplicate / delete.
import { el, dismissOnOutside } from './dom.js';
import { icon } from './icons.js';
import { TH } from './strings-th.js';
import { openModal, toast } from './feedback.js';
import { backupDue } from '../core/files.js';
import { getLastBackupAt } from './files.js';
import { SHEET } from '../core/sheet-spec.js';
import { framesIn } from '../core/anim.js';
import { validGameId, suggestGameId } from '../core/sheet-export.js';
import { hasCompression } from '../core/png.js';

// ---------- Thai dates ----------
const MIN = 60000, HOUR = 3600000;

export function thaiDate(ts) {
  const d = new Date(ts);
  return `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear() + 543}`;
}

const dayStart = (ts) => { const d = new Date(ts); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };

export function relativeThai(ts, now = Date.now()) {
  const H = TH.home;
  const ms = now - ts;
  if (ms < MIN) return H.justNow;
  if (ms < HOUR) return H.minutesAgo(Math.floor(ms / MIN));
  const days = Math.round((dayStart(now) - dayStart(ts)) / 86400000);
  if (days <= 0) return H.hoursAgo(Math.floor(ms / HOUR));
  if (days === 1) return H.yesterday;
  if (days < 7) return H.daysAgo(days);
  return thaiDate(ts);
}

const NAME_MAX = 32;
const perDir = (t) => SHEET.anims.reduce((n, a) => n + framesIn(t, a), 0); // frames in one direction
const PRESETS = [16, 32, 64, 128];
const SIZE_OK = (s) => /^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= 256;

export function mountHome(root, api) {
  const H = TH.home;
  const N = TH.newSheet;
  let projects = [];
  let pop = null;
  let undismiss = null;

  const newBtn = el('button', { class: 'cta', id: 'btn-new', type: 'button', text: H.newProject });
  const backupBtn = el('button', { class: 'cta plain', id: 'btn-backup', type: 'button', text: TH.menu.backup });
  const restoreBtn = el('button', { class: 'cta plain', id: 'btn-restore', type: 'button', text: TH.menu.restore });
  backupBtn.addEventListener('click', () => api.onBackup());
  restoreBtn.addEventListener('click', () => api.onRestore());
  const gameBtn = el('button', { class: 'cta plain', id: 'btn-game', type: 'button', hidden: true, text: TH.game.title });
  gameBtn.addEventListener('click', () => gameDialog());
  const head = el('header', { class: 'home-head' }, el('h1', { class: 'home-title', text: H.title }), el('span', { class: 'spacer' }), restoreBtn, backupBtn, gameBtn, newBtn);
  const list = el('ul', { class: 'cards' });
  const empty = el('p', { class: 'home-empty', text: H.empty });
  // calm reminder, not an alarm; "ไว้ก่อน" hides it until the app is reopened
  let remindDismissed = false;
  const remind = el('div', { class: 'remind', id: 'backup-remind', hidden: true });
  root.replaceChildren(head, el('div', { class: 'home-body' }, remind, list, empty));

  function renderRemind() {
    const due = !remindDismissed && backupDue({ hasProjects: projects.length > 0, lastBackupAt: getLastBackupAt() });
    remind.hidden = !due;
    remind.replaceChildren();
    if (!due) return;
    const go = el('button', { class: 'remind-btn', type: 'button', text: TH.menu.backup });
    go.addEventListener('click', () => api.onBackup());
    const later = el('button', { class: 'remind-btn plain', type: 'button', text: TH.files.later });
    later.addEventListener('click', () => { remindDismissed = true; renderRemind(); });
    remind.append(el('span', { class: 'remind-text', text: TH.files.remind }), go, later);
  }

  const closePop = () => {
    if (pop) { pop.remove(); pop = null; }
    if (undismiss) { undismiss(); undismiss = null; }
  };

  function render() {
    closePop();
    list.replaceChildren();
    empty.hidden = projects.length > 0;
    renderRemind();
    gameBtn.hidden = !projects.some((p) => p.kind === 'character');
    const now = Date.now();
    for (const p of projects) {
      const thumb = p.thumb
        ? el('img', { class: 'card-thumb', src: p.thumb, alt: '' })
        : el('span', { class: 'card-thumb none' });
      const open = el('button', { class: 'card-open', type: 'button', 'data-id': p.id, 'aria-label': `${H.open} ${p.name}` },
        el('span', { class: 'thumb-frame' }, thumb),
        el('span', { class: 'card-name', text: p.name }),
        el('span', { class: 'card-date', text: relativeThai(p.updatedAt, now) }));
      if (p.kind === 'character') open.append(el('span', { class: 'card-badge', text: H.charBadge }));
      open.addEventListener('click', () => api.onOpen(p.id));
      const more = el('button', { class: 'card-more tbtn', type: 'button', 'aria-label': `${H.more}: ${p.name}`, 'aria-haspopup': 'menu' }, icon('menu'));
      more.addEventListener('click', () => openMenu(p, more));
      list.append(el('li', { class: 'card', 'data-id': p.id }, open, more));
    }
  }

  async function refresh() {
    try {
      projects = await api.getStore().listProjects();
    } catch {
      toast(H.listFail, 'warn');
      projects = [];
    }
    render();
  }

  function openMenu(p, anchor) {
    if (pop) { closePop(); return; }
    const r = anchor.getBoundingClientRect();
    const item = (cls, label, fn) => {
      const b = el('button', { class: `pop-item ${cls}`, type: 'button', role: 'menuitem', text: label });
      b.addEventListener('click', () => { closePop(); fn(); });
      return b;
    };
    pop = el('div', { class: 'popover card-pop', role: 'menu', style: `top:${r.bottom + 4}px;right:${Math.max(8, window.innerWidth - r.right)}px` },
      item('rename', H.rename, () => renameDialog(p)),
      item('dup', H.duplicate, () => duplicate(p)),
      item('del', H.remove, () => deleteDialog(p)));
    document.body.appendChild(pop);
    undismiss = dismissOnOutside(pop, closePop, [anchor]);
    pop.querySelector('button').focus();
  }

  function renameDialog(p) {
    const input = el('input', { class: 'field', type: 'text', maxlength: String(NAME_MAX), value: p.name, 'aria-label': H.nameLabel });
    const save = async () => {
      const v = input.value.trim();
      if (!v || v === p.name) return;
      try {
        await api.getStore().renameProject(p.id, v);
        await refresh();
      } catch { toast(H.saveFail, 'warn'); }
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { save(); modal.close(); }
    });
    const modal = openModal({
      title: H.renameTitle,
      body: input,
      focus: 'input',
      actions: [
        { label: TH.modal.cancel, kind: 'plain' },
        { label: H.rename, kind: 'primary', onClick: () => { save(); } },
      ],
    });
    input.select();
  }

  function deleteDialog(p) {
    openModal({
      title: H.deleteTitle(p.name),
      body: H.deleteBody,
      actions: [
        { label: H.remove, kind: 'danger', onClick: async () => {
          try {
            await api.getStore().deleteProject(p.id);
            await refresh();
          } catch { toast(H.saveFail, 'warn'); }
        } },
        { label: H.keep, kind: 'plain' },
      ],
    });
  }

  async function duplicate(p) {
    await api.runExclusive(async () => { // a second tap during the copy does nothing
      toast(H.copying);
      try {
        const store = api.getStore();
        const doc = await store.loadProject(p.id);
        doc.id = crypto.randomUUID();
        doc.name = p.name.slice(0, NAME_MAX - H.copySuffix.length) + H.copySuffix;
        if (doc.kind === 'character') doc.gameId = ''; // a copy must not export over the original's strip in the game
        await store.saveProject(doc, p.thumb);
        await refresh();
        toast(H.copied);
      } catch { toast(H.saveFail, 'warn'); }
    });
  }

  // Batch export: tick characters, give each a unique valid game id, one PNG for all of them.
  function gameDialog() {
    const G = TH.game;
    const chars = projects.filter((p) => p.kind === 'character');
    if (!chars.length) return;
    const rows = chars.map((p) => {
      const check = el('input', { class: 'game-pick', type: 'checkbox', 'aria-label': G.pick(p.name) });
      const idIn = el('input', {
        class: 'field game-id', type: 'text', maxlength: '40', value: suggestGameId(p.name, p.gameId), 'aria-label': `${G.idLabel}: ${p.name}`,
        autocapitalize: 'none', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false',
      });
      const msg = el('p', { class: 'field-error', role: 'alert', hidden: true });
      const line = el('div', { class: 'game-row' },
        el('label', { class: 'game-check' }, check, el('span', { class: 'game-name', text: p.name })),
        idIn, msg);
      idIn.addEventListener('keydown', (e) => e.stopPropagation());
      for (const x of [check, idIn]) x.addEventListener(x === check ? 'change' : 'input', () => update());
      return { p, check, idIn, msg, line };
    });
    const hint = el('p', { class: 'field-hint', text: G.idHint });
    const emptyHint = el('p', { class: 'field-hint id-empty', hidden: true, text: G.idEmptyBatch });
    const body = el('div', { class: 'game-export game-list' }, el('p', { class: 'game-intro', text: G.homeBody }), hint, emptyHint, ...rows.map((r) => r.line));
    let goBtn = null;
    function update() {
      const picked = rows.filter((r) => r.check.checked);
      const seen = new Map();
      for (const r of picked) seen.set(r.idIn.value, (seen.get(r.idIn.value) || 0) + 1);
      let ok = picked.length > 0;
      emptyHint.hidden = !picked.some((r) => r.idIn.value === '');
      for (const r of rows) {
        const on = r.check.checked;
        const v = r.idIn.value;
        const bad = on && !validGameId(v);
        const dup = on && !bad && seen.get(v) > 1;
        r.msg.hidden = !(bad && v !== '') && !dup;
        r.msg.textContent = dup ? G.idDuplicate : G.idInvalid;
        r.idIn.setAttribute('aria-invalid', String(bad && v !== '' || dup));
        if (bad || dup) ok = false;
      }
      if (goBtn) goBtn.disabled = !ok;
    }
    async function go() {
      const picked = rows.filter((r) => r.check.checked);
      if (!hasCompression()) { toast(G.noCompression, 'warn'); return; } // before loading hundreds of cels for nothing
      await api.runExclusive(async () => { // the editor, a card or a new sheet cannot start mid-batch
        toast(G.loading);
        const store = api.getStore();
        try {
          const entries = [];
          for (const r of picked) {
            const doc = await store.loadProject(r.p.id); // one at a time: a character can hold hundreds of cels
            const id = r.idIn.value;
            if (doc.gameId !== id) {
              doc.gameId = id; // on the loaded doc itself: the layers' accessors are bound to this object
              await store.setGameId(r.p.id, id); // record-only: never write back a possibly stale copy of the layers
            }
            entries.push({ doc, id });
          }
          await refresh();
          await api.onExportGame(entries);
        } catch {
          toast(G.loadFail, 'warn');
        }
      });
    }
    const modal = openModal({
      title: G.title,
      body,
      focus: '.game-pick',
      actions: [
        { label: TH.modal.cancel, kind: 'plain' },
        { label: G.export, kind: 'primary', onClick: () => { go(); } },
      ],
    });
    goBtn = modal.box.querySelector('.mbtn.primary');
    update();
  }

  function newSheet() {
    let size = { w: 32, h: 32 };
    let kind = 'image';
    let template = 'human';
    let dirMode = 'mirror';
    const used = new Set(projects.map((p) => p.name));
    let n = projects.length + 1;
    while (used.has(N.defaultName(n))) n++;
    let nc = projects.filter((p) => p.kind === 'character').length + 1;
    while (used.has(N.defaultCharName(nc))) nc++;
    const defaultName = () => (kind === 'character' ? N.defaultCharName(nc) : N.defaultName(n));

    const presetBtns = PRESETS.map((s) => {
      const side = 14 + Math.round(Math.log2(s / 16) * 10); // tile glyph grows with the size
      const b = el('button', { class: 'preset', type: 'button', 'data-size': s },
        el('span', { class: 'preset-box', style: `width:${side}px;height:${side}px` }),
        el('span', { class: 'preset-lbl', text: `${s}×${s}` }));
      b.addEventListener('click', () => {
        wIn.value = String(s); hIn.value = String(s);
        update();
      });
      return b;
    });
    const numField = (label, v) => {
      const input = el('input', { class: 'field num-field', type: 'number', inputmode: 'numeric', min: '1', max: '256', step: '1', value: String(v), 'aria-label': label });
      input.addEventListener('input', update);
      input.addEventListener('keydown', (e) => e.stopPropagation());
      return input;
    };
    const wIn = numField(N.width, size.w);
    const hIn = numField(N.height, size.h);
    const err = el('p', { class: 'field-error', role: 'alert', hidden: true, text: N.invalid });
    const nameIn = el('input', { class: 'field', type: 'text', maxlength: String(NAME_MAX), value: N.defaultName(n), 'aria-label': N.name });
    nameIn.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') go(); });

    // two choice cards: ภาพ (default) and ตัวละคร / ซอมบี้
    const kindBtn = (k, label) => el('button', { class: 'kind-card', type: 'button', 'data-kind': k, 'aria-pressed': String(k === kind), text: label });
    const kindBtns = [kindBtn('image', N.kindImage), kindBtn('character', N.kindChar)];
    const choiceRow = (label, key, choices, get, set) => {
      const btns = choices.map(([v, text, sub]) => {
        const b = el('button', { class: 'choice', type: 'button', [`data-${key}`]: v, 'aria-pressed': String(get() === v) },
          el('span', { class: 'choice-main', text: text }), sub ? el('span', { class: 'choice-sub', text: sub }) : null);
        b.addEventListener('click', () => { set(v); for (const x of btns) x.setAttribute('aria-pressed', String(x.dataset[key] === v)); });
        return b;
      });
      return el('div', { class: 'choice-block' }, el('span', { class: 'choice-label', text: label }), el('div', { class: 'choice-row', role: 'group', 'aria-label': label }, btns));
    };
    const charFields = el('div', { class: 'char-fields', hidden: true },
      choiceRow(N.template, 'template', [
        ['human', N.human, N.framesPerDir(perDir('human'))],
        ['animal', N.animal, N.framesPerDir(perDir('animal'))],
      ], () => template, (v) => { template = v; }),
      choiceRow(N.dirs, 'dirmode', [['mirror', N.dirMirror], ['all8', N.dirAll8]], () => dirMode, (v) => { dirMode = v; }));
    const imageFields = el('div', { class: 'image-fields' },
      el('div', { class: 'preset-row', role: 'group', 'aria-label': N.size }, presetBtns),
      el('div', { class: 'size-row' },
        el('label', { class: 'size-cell' }, el('span', { text: N.width }), wIn),
        el('span', { class: 'times', 'aria-hidden': 'true', text: '×' }),
        el('label', { class: 'size-cell' }, el('span', { text: N.height }), hIn)),
      err);
    const body = el('div', { class: 'new-sheet' },
      el('div', { class: 'kind-row', role: 'group', 'aria-label': N.kind }, kindBtns),
      imageFields, charFields,
      el('label', { class: 'name-row' }, el('span', { text: N.name }), nameIn));
    for (const b of kindBtns) {
      b.addEventListener('click', () => {
        const next = b.dataset.kind;
        if (next === kind) return;
        if (nameIn.value === defaultName()) { kind = next; nameIn.value = defaultName(); } else kind = next; // keep a name the owner typed
        for (const x of kindBtns) x.setAttribute('aria-pressed', String(x.dataset.kind === kind));
        update();
      });
    }

    function valid() { return kind === 'character' || (SIZE_OK(wIn.value) && SIZE_OK(hIn.value)); }
    function update() {
      const ok = valid();
      imageFields.hidden = kind === 'character';
      charFields.hidden = kind !== 'character';
      err.hidden = SIZE_OK(wIn.value) && SIZE_OK(hIn.value);
      wIn.setAttribute('aria-invalid', String(!SIZE_OK(wIn.value)));
      hIn.setAttribute('aria-invalid', String(!SIZE_OK(hIn.value)));
      createBtn.disabled = !ok;
      for (const b of presetBtns) {
        const s = b.dataset.size;
        b.setAttribute('aria-pressed', String(SIZE_OK(wIn.value) && SIZE_OK(hIn.value) && wIn.value === s && hIn.value === s));
      }
    }
    let createBtn;
    function go() {
      if (!valid()) return;
      const name = nameIn.value.trim() || defaultName();
      modal.close();
      if (kind === 'character') { api.onCreate({ kind: 'character', name, template, dirMode }); return; }
      api.onCreate({ w: Number(wIn.value), h: Number(hIn.value), name });
    }
    const modal = openModal({
      title: N.title,
      body,
      focus: '.preset[aria-pressed="true"]',
      actions: [
        { label: TH.modal.cancel, kind: 'plain' },
        { label: N.create, kind: 'primary', onClick: () => { go(); return false; } },
      ],
    });
    createBtn = modal.box.querySelector('.mbtn.primary');
    update();
  }

  newBtn.addEventListener('click', newSheet);
  return { refresh, closePop, newSheet, gameDialog };
}
