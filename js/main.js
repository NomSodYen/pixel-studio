import { createDoc } from './core/doc.js';
import { History } from './core/history.js';
import { loadGamePalette, hexToColor } from './core/palette.js';
import { TOOLS, selectionApi, installSelectionGuard } from './core/tools.js';
import { openStore } from './core/storage.js';
import { CanvasView } from './ui/canvas-view.js';
import { attachInput, commitPending } from './ui/input.js';
import { TH } from './ui/strings-th.js';
import { toast, showUpdateRow, showBanner, hideBanner, pixelDissolve, installPressFeedback, openModal, modalOpen } from './ui/feedback.js';
import { mountToolbar } from './ui/toolbar.js';
import { mountSelbar, SELBAR_H } from './ui/selbar.js';
import { mountPalette } from './ui/palette-panel.js';
import { mountLayers } from './ui/layers-panel.js';
import { mountTopbar } from './ui/topbar.js';
import { mountMenu, loadSettings, saveSettings } from './ui/menu.js';
import { mountAnimStrip } from './ui/anim-strip.js';
import { mountAnimGrid } from './ui/anim-grid.js';
import { mountDirPad } from './ui/anim-pad.js';
import { mountAnimPreview } from './ui/anim-preview.js';
import { setDirMode } from './core/frame-ops.js';
import { mountHome } from './ui/home.js';
import { createAutosave, attachAutosaveEvents, makeThumbDataUrl } from './ui/autosave.js';
import { createOnboarding, onboardingSeen } from './ui/onboarding.js';
import { createSound } from './ui/sound.js';
import { viewScale } from './core/files.js';
import { exportPng, exportGame, backupEntries, restoreFromText, pickRestoreFile, RESTORE_MAX_BYTES } from './ui/files.js';
import { shouldRegisterSW } from './core/pwa.js';
import * as animLib from './core/anim.js';
import { validGameId, suggestGameId } from './core/sheet-export.js';
import { hasCompression } from './core/png.js';
import { el } from './ui/dom.js';

const state = { toolId: 'pen', color: 0xff000000, mirror: false, filled: false };
const settings = loadSettings();

// The open project. doc/history are replaced on every open (a fresh History per project, with the
// selection guard re-installed); everything else reads them through `session` / `chrome` getters.
const session = { doc: createDoc({ w: 32, h: 32, name: TH.newDocName }), history: null, active: false };
const view = new CanvasView(document.getElementById('canvas'), document.getElementById('workspace'));
view.setDoc(session.doc);

const emit = (name) => document.dispatchEvent(new CustomEvent('ps-action', { detail: name }));

// Onion skin: the previous frame of a character doc, drawn faint under the open frame.
function refreshOnion() {
  const d = session.doc;
  let img = null;
  if (settings.onion && animLib.isCharacter(d)) {
    const prev = animLib.prevFrameKey(d, d.frame);
    if (prev) img = animLib.frameImage(d, prev, { useOpacity: true });
  }
  view.onion = img;
}

function applySettings() {
  view.showGrid = !!settings.pixelGrid;
  view.tileGrid = settings.tileGrid || 0;
  refreshOnion();
  view.redraw();
}
applySettings();

// Tools get a fresh context each call so they always see the current color/mirror/doc.
const getCtx = () => ({
  doc: session.doc,
  history: session.history,
  color: state.color,
  mirror: state.mirror,
  filled: state.filled,
  setColor,
  onPreview: () => {
    view.selection = selectionNow();
    view.markDirty();
  },
});
const selectionNow = () => selectionApi.getSelection();

function setColor(c) {
  state.color = c >>> 0;
  emit('color');
}

function setTool(id) {
  if (!TOOLS[id] || id === state.toolId) return;
  input.cancelStroke(); // a drag still in progress (pen down while switching) must not outlive its tool
  commitPending(getCtx);
  state.toolId = id;
  view.selection = selectionNow();
  view.markDirty();
  emit('tool:' + id);
}

function setMirror(on) {
  state.mirror = on;
  view.mirror = on;
  view.redraw();
  emit('mirror');
}

// Any history change (stroke, undo, layer op) repaints the canvas and refreshes the chrome.
function makeHistory() {
  const h = new History();
  h.onChange = () => {
    if (h !== session.history) return; // a replaced history never talks to the UI again
    view.markDirty();
    emit('history');
  };
  installSelectionGuard(h, getCtx);
  return h;
}
session.history = makeHistory();

function onAction(name) {
  if (name.startsWith('tool:')) setTool(name.slice(5));
  else if (name === 'mirror') setMirror(!state.mirror);
  else {
    if (name === 'blocked:locked') toast(TH.blocked.locked, 'warn');
    else if (name === 'blocked:hidden') toast(TH.blocked.hidden, 'warn');
    else if (name === 'blocked:linked') toast(TH.blocked.linked, 'warn');
    emit(name); // setTool/setMirror already emit their own event
  }
}

const input = attachInput({
  workspaceEl: document.getElementById('workspace'),
  view,
  getCtx,
  getTool: () => TOOLS[state.toolId],
  getHistory: () => session.history,
  isActive: () => session.active,
  isBlocked: () => modalOpen() || onboarding.isOpen(),
  settings,
  onAction,
});

// Space the overlay panels need around the canvas, reserved for every character frame (linked or not), whatever the
// panels' state: fitView already keeps a 24 px margin around the canvas, so each band handed to the view is 24 px smaller
// than the panel it protects. Portrait: a top band (pad 8+152, preview row 8+136+4 shadow). Landscape: a left column for
// the preview (8+148+4 shadow) and a right column for the pad with the linked banner under it (8+152+8).
const FIT_MARGIN = 24;
const ANIM_TOP_PORTRAIT = 160 - FIT_MARGIN;
const ANIM_TOP_LANDSCAPE = 0; // the landscape banner lives in the pad column, so no top band
const ANIM_LEFT_LANDSCAPE = 168 - FIT_MARGIN;
const ANIM_RIGHT_LANDSCAPE = 168 - FIT_MARGIN;
const drawerEl = document.getElementById('drawer');
const layersOpen = () => drawerEl.classList.contains('open');
const portraitMQ = window.matchMedia('(orientation: portrait)');
// Keep the canvas inside the part of the workspace the layers drawer/sheet does not cover.
function relayout() {
  let right = 0, bottom = 0;
  if (layersOpen()) {
    if (portraitMQ.matches) bottom = drawerEl.offsetHeight;
    else right = view.workspace.getBoundingClientRect().right - (window.innerWidth - drawerEl.offsetWidth);
  }
  // Character docs reserve room for the overlay panels on every frame, so the canvas never jumps between frames.
  const char = animLib.isCharacter(session.doc);
  const portrait = portraitMQ.matches;
  const top = char ? (portrait ? ANIM_TOP_PORTRAIT : ANIM_TOP_LANDSCAPE) : 0;
  const left = char && !portrait ? ANIM_LEFT_LANDSCAPE : 0;
  view.setInset(right + (char && !portrait ? ANIM_RIGHT_LANDSCAPE : 0), bottom, top, left);
  document.getElementById('anim-overlay').style.setProperty('--inset-r', `${right}px`); // the direction pad steps left of the layers drawer
}
window.addEventListener('resize', relayout);

// Selection bar: a layout row under the workspace, shown while a selection exists. While it is
// hidden the fitted canvas keeps that much room free, so showing it never moves or resizes the canvas.
view.setReserveBottom(SELBAR_H);
mountSelbarUi();
function mountSelbarUi() {
  const bar = mountSelbar(document.getElementById('selbar'), {
    selectionApi,
    getCtx,
    syncView: () => input.syncView(),
    notify: (name) => onAction(name),
    setShown(on) {
      document.body.classList.toggle('has-selbar', on);
      view.setReserveBottom(on ? 0 : SELBAR_H);
      relayout();
      view.refreshSize(); // measure the new workspace height now, not on the next resize callback
    },
  });
  view.onSelection = (sel) => bar.update(sel);
}
const onboarding = createOnboarding();
// export / backup / restore are defined below (they need the store); the menu calls them lazily
const menu = mountMenu({
  settings, applySettings,
  help: () => { onboarding.show(); emit('help'); },
  fit: () => view.fit(),
  getDoc: () => session.doc,
  setDirMode(mode) {
    const r = runFrameOp((d) => setDirMode(d, mode));
    if (r && r.patch) toast(TH.anim.dirModeDone[mode]);
  },
  exportPng: () => exportDialog(),
  exportGame: () => gameExportDialog(),
  backup: () => doBackup(),
  restore: () => doRestore(),
});
const chrome = {
  get doc() { return session.doc; },
  get history() { return session.history; },
  view, state, settings,
  setTool, setColor, setMirror,
  commitPending: () => commitPending(getCtx),
  emitAction: emit,
  undo: () => input.undoRedo('undo'),
  redo: () => input.undoRedo('redo'),
  goHome: () => goHome(),
  toggleLayers() {
    drawerEl.classList.toggle('open');
    emit('layers-toggle');
  },
  layersOpen,
  toggleMenu: (anchor) => menu.toggle(anchor),
};
mountToolbar(document.getElementById('toolbar'), chrome);
mountTopbar(document.getElementById('topbar'), chrome);
mountLayers(drawerEl, chrome);

// Frame strip + onion skin (character docs). runFrameOp: every frame op replaces or deletes cels, so a live
// stroke is cancelled and a floating selection folded in BEFORE the op runs.
function runFrameOp(fn) {
  if (!session.active || !animLib.isCharacter(session.doc)) return null;
  input.cancelStroke();
  commitPending(getCtx);
  const r = fn(session.doc);
  if (r.blocked) toast(TH.anim.blocked[r.blocked] || TH.blocked.linked, 'warn');
  if (r.patch) session.history.push(r.patch); // onChange repaints and emits 'history'
  if (r.moved !== undefined) {
    if (r.moved || r.skipped) toast(TH.anim.feetDone(r.moved, r.skipped), r.skipped ? 'warn' : 'info');
    else if (!r.blocked) toast(TH.anim.feetNone);
  }
  return r;
}
const dirPad = mountDirPad(document.getElementById('anim-overlay'), {
  getDoc: () => session.doc,
  gotoFrame: (key) => gotoFrame(key),
  runOp: runFrameOp,
});
const preview = mountAnimPreview(document.getElementById('anim-overlay'), {
  getDoc: () => session.doc,
  settings,
  saveSettings: () => { saveSettings(settings); applySettings(); },
});
const grid = mountAnimGrid(document.getElementById('animgrid'), {
  getDoc: () => session.doc,
  gotoFrame: (key) => gotoFrame(key),
});
const strip = mountAnimStrip(document.getElementById('framestrip'), {
  getDoc: () => session.doc,
  gotoFrame: (key) => gotoFrame(key),
  runOp: runFrameOp,
  settings,
  saveSettings: () => { saveSettings(settings); applySettings(); },
  openGrid: () => grid.open(),
});
document.addEventListener('ps-action', (e) => {
  if (e.detail === 'frame' || e.detail === 'history' || e.detail === 'project-open') {
    if (e.detail === 'project-open') grid.close();
    refreshOnion();
    strip.update();
    grid.update(e.detail);
    dirPad.update();
    preview.update();
  }
});
// registered after the layers panel so the drawer has re-rendered before we measure it
document.addEventListener('ps-action', (e) => {
  if (e.detail === 'layers-toggle') grid.close(); // the drawer (z 20) would open hidden under the sheet (z 30)
  if (e.detail === 'layers-toggle' || e.detail === 'history' || e.detail === 'layer' || e.detail === 'banner' || e.detail === 'project-open') relayout();
});

let pal = { colors: ['#000000', '#ffffff'], ramps: [] };
try {
  pal = await loadGamePalette();
  state.color = hexToColor(pal.colors[0]);
} catch (err) {
  console.error('palette load failed', err);
}
mountPalette(document.getElementById('bottombar'), chrome, pal);

// ---------- sounds, press feedback ----------
const sound = createSound(settings);
sound.attach();
installPressFeedback();

// ---------- storage, autosave ----------
let store = null; // null = in-memory mode (storage unavailable): the banner explains, the app keeps working
let saveBannerShown = false;
// In memory mode (or when saves fail) "สำรองงาน" is the only way to keep the work.
const showNoStorageBanner = () => showBanner(TH.banner.noStorage, { label: TH.banner.backup, onClick: () => doBackup() });
const autosave = createAutosave({
  store: {
    saveProject: (d, t) => store.saveProject(d, t),
    requestPersist: () => store.requestPersist(),
  },
  getDoc: () => (store ? session.doc : null),
  makeThumb: makeThumbDataUrl,
  beforeFlush: () => { if (session.active) commitPending(getCtx); },
  onError: () => { saveBannerShown = true; showNoStorageBanner(); },
  onSaved: () => { if (saveBannerShown) { saveBannerShown = false; hideBanner(); } },
});
attachAutosaveEvents(autosave, { isActive: () => !!store && session.active });

const homeEl = document.getElementById('home');
function setScreen(name) {
  document.body.dataset.screen = name;
  homeEl.hidden = name !== 'home';
}

const home = mountHome(homeEl, {
  getStore: () => store,
  onOpen: (id) => openProject(id),
  onCreate: (opts) => newProject(opts),
  onBackup: () => doBackup(),
  onRestore: () => doRestore(),
  onExportGame: (entries) => runGameExport(entries),
  runExclusive: (fn) => runExclusive(fn),
});

// ---------- export PNG, backup, restore ----------
function exportDialog() {
  if (!session.active) return;
  commitPending(getCtx);
  const F = TH.files;
  const doc = session.doc;
  const big = viewScale(doc.w, doc.h);
  const run = async (scale) => {
    try {
      const how = await exportPng(doc, scale);
      if (how !== 'cancelled') toast(F.exported);
    } catch (err) {
      console.error('export failed', err);
      toast(F.exportFail, 'warn');
    }
  };
  openModal({
    title: F.exportTitle,
    body: F.exportBody(doc.w, doc.h, big),
    actions: [
      { label: TH.modal.cancel, kind: 'plain' },
      { label: F.export1x, kind: 'plain', onClick: () => { run(1); } },
      { label: F.exportBig(big), kind: 'primary', onClick: () => { run(big); } },
    ],
  });
}

// ---------- export for the game (character docs) ----------
// Shared by the editor dialog and the Home dialog. Resolves true when a file was handed over.
async function runGameExport(entries) {
  const G = TH.game;
  try {
    const how = await exportGame(entries);
    if (how === 'cancelled') return false;
    toast(G.done);
    return true;
  } catch (err) {
    console.error('game export failed', err);
    toast(hasCompression() ? G.fail : G.noCompression, 'warn');
    return false;
  }
}

function gameExportDialog() {
  if (!session.active || !animLib.isCharacter(session.doc)) return;
  commitPending(getCtx);
  const G = TH.game;
  const doc = session.doc;
  const input = el('input', {
    class: 'field game-id', type: 'text', maxlength: '40', value: suggestGameId(doc.name, doc.gameId), 'aria-label': G.idLabel,
    autocapitalize: 'none', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false',
  });
  const hint = el('p', { class: 'field-hint', text: G.idHint });
  const err = el('p', { class: 'field-error', role: 'alert', hidden: true, text: G.idInvalid });
  const empty = el('p', { class: 'field-hint id-empty', hidden: true, text: G.idEmpty });
  const body = el('div', { class: 'game-export' }, el('label', { class: 'name-row' }, el('span', { text: G.idLabel }), input), hint, empty, err);
  let okBtn = null;
  const update = () => {
    const ok = validGameId(input.value);
    err.hidden = ok || input.value === '';
    empty.hidden = input.value !== '';
    input.setAttribute('aria-invalid', String(!ok && input.value !== ''));
    if (okBtn) okBtn.disabled = !ok;
  };
  const go = () => {
    const id = input.value;
    if (!validGameId(id)) return false;
    doc.gameId = id;
    emit('meta');
    runGameExport([{ doc, id }]);
    return true;
  };
  input.addEventListener('input', update);
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && go()) modal.close();
  });
  const modal = openModal({
    title: G.title,
    body,
    focus: '.game-id',
    actions: [
      { label: TH.modal.cancel, kind: 'plain' },
      { label: G.export, kind: 'primary', onClick: () => go() },
    ],
  });
  okBtn = modal.box.querySelector('.mbtn.primary');
  update();
}

// Everything in the store, with the open project replaced by the live copy (so a backup keeps
// edits even when the last save failed).
async function gatherBackupEntries() {
  if (session.active) {
    commitPending(getCtx);
    if (store) await autosave.flush();
  }
  const entries = [];
  if (store) {
    for (const p of await store.listProjects()) {
      if (session.active && p.id === session.doc.id) continue;
      try { entries.push({ doc: await store.loadProject(p.id), updatedAt: p.updatedAt }); } catch { /* unreadable: left out */ }
    }
  }
  if (session.active) entries.push({ doc: session.doc, updatedAt: Date.now() });
  return entries;
}

let backingUp = false;
async function doBackup() {
  if (backingUp) return;
  backingUp = true;
  try {
    const entries = await gatherBackupEntries();
    if (!entries.length) { toast(TH.files.backupNone, 'warn'); return; }
    const how = await backupEntries(entries);
    if (how !== 'cancelled') toast(TH.files.backupDone(entries.length));
    if (store && document.body.dataset.screen === 'home') await home.refresh();
  } catch (err) {
    console.error('backup failed', err);
    toast(TH.files.backupFail, 'warn');
  } finally { backingUp = false; }
}

async function doRestore() {
  if (!store) { toast(TH.files.restoreNoStore, 'warn'); return; }
  const file = await pickRestoreFile();
  if (!file) return;
  if (file.size > RESTORE_MAX_BYTES) { toast(TH.files.restoreTooBig, 'warn'); return; }
  try {
    // a failing flush must not abort the restore; the open doc's id is reserved either way
    if (session.active) { try { await autosave.flush({ commit: true }); } catch { /* keep going */ } }
    const open = session.active ? [session.doc.id] : [];
    const { saved, skipped } = await restoreFromText(await file.text(), store, makeThumbDataUrl, open);
    if (!saved) { toast(skipped ? TH.files.restoreFail : TH.files.restoreNone, 'warn'); return; }
    toast(skipped ? TH.files.restoreSkipped(saved, skipped) : TH.files.restoreDone(saved), skipped ? 'warn' : 'info');
    if (document.body.dataset.screen === 'home') await home.refresh();
  } catch (err) {
    toast(err && err.name === 'PxsError' && err.message ? err.message : TH.files.restoreFail, 'warn');
  }
}

// Ask whether to leave when the last save failed. Resolves true = leave anyway.
function confirmLeave() {
  return new Promise((resolve) => {
    let decided = false;
    const decide = (v) => { decided = true; resolve(v); };
    openModal({
      title: TH.leave.title,
      body: TH.leave.body,
      actions: [
        { label: TH.leave.go, kind: 'danger', onClick: () => decide(true) },
        { label: TH.leave.stay, kind: 'plain', onClick: () => decide(false) },
      ],
      onClose: () => { if (!decided) resolve(false); }, // Escape = stay
    });
  });
}

// Fold a floating selection in, drop the selection, save everything. Resolves false when the save
// failed and the user chose to stay (the doc is kept and the editor stays active).
async function leaveEditor() {
  if (!session.active) return true;
  commitPending(getCtx);
  selectionApi.clearSelection(getCtx());
  session.active = false; // no more input/autosave events while flushing, so reset() cannot drop a stroke
  const ok = await autosave.flush();
  if (!ok && !(await confirmLeave())) {
    session.active = true;
    autosave.schedule(); // retry later
    return false;
  }
  autosave.reset();
  return true;
}

let busy = false;
// Run fn under the same guard as openProject / newProject / goHome: nothing else can start meanwhile.
async function runExclusive(fn) {
  if (busy) return undefined;
  busy = true;
  try { return await fn(); } finally { busy = false; }
}
async function openDoc(doc, { fresh = false } = {}) {
  if (!(await leaveEditor())) return;
  session.history = makeHistory(); // fresh History per project, guard installed in makeHistory
  session.doc = doc;
  session.active = true;
  document.body.dataset.kind = doc.kind || 'image';
  input.resetGestures(); // nothing from the previous project may linger in the gesture machine
  state.mirror = false;
  view.mirror = false;
  setScreen('editor');
  view.refreshSize(); // the workspace was display:none until now
  view.setDoc(doc);
  relayout();
  emit('project-open');
  emit('mirror');
  if (fresh) autosave.schedule(); // a brand-new project gets a card straight away
  pixelDissolve(view.workspace);
  if (!onboardingSeen()) onboarding.show();
  requestAnimationFrame(relayout);
}

async function openProject(id) {
  if (busy) return;
  busy = true;
  try {
    let doc;
    try { doc = await store.loadProject(id); } catch { toast(TH.home.openFail, 'warn'); return; }
    await openDoc(doc);
  } finally { busy = false; }
}

async function newProject({ kind = 'image', w, h, name, template, dirMode } = {}) {
  if (busy) return;
  busy = true;
  try {
    const doc = kind === 'character' ? animLib.createCharacter({ name, template, dirMode }) : createDoc({ w, h, name });
    await openDoc(doc, { fresh: true });
  } finally { busy = false; }
}

// Switch the character doc to another frame. A live stroke is cancelled and a floating selection is
// committed first, so no pixels land in (or vanish from) the wrong frame.
function gotoFrame(key) {
  if (!session.active || !animLib.isCharacter(session.doc)) return false;
  input.cancelStroke();
  commitPending(getCtx);
  selectionApi.clearSelection(getCtx());
  const ok = animLib.setFrame(session.doc, key);
  view.markDirty();
  emit('frame');
  return ok;
}

async function goHome() {
  if (busy) return;
  if (!store) { toast(TH.top.homeNoStore, 'warn'); return; }
  busy = true;
  try {
    menu.close();
    if (!(await leaveEditor())) return;
    grid.close();
    await home.refresh(); // list is current before Home appears (no stale flash)
    setScreen('home');
  } finally { busy = false; }
}

try {
  store = await openStore();
} catch (err) {
  console.error('storage unavailable', err);
  store = null;
}
if (store) {
  setScreen('home');
  await home.refresh();
} else {
  showNoStorageBanner();
  await openDoc(createDoc({ w: 32, h: 32, name: TH.newDocName }));
}

// ---------- installable + offline (sw.js precaches the app; see core/pwa.js for when it is allowed) ----------
if ('serviceWorker' in navigator && shouldRegisterSW(location)) {
  // The new worker skips waiting and claims this page, so files loaded later could belong to a newer
  // build than the running code. When that happens (not on the very first install) offer a reload.
  const hadController = !!navigator.serviceWorker.controller;
  let updateShown = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || updateShown) return;
    updateShown = true;
    showUpdateRow(TH.files.update, async () => {
      if (store && session.active) commitPending(getCtx);
      const saved = store ? await autosave.flush({ commit: true }) : false;
      if (!saved && !(await confirmLeave())) return;
      location.reload();
    });
  });
  navigator.serviceWorker.register('sw.js').catch((err) => console.warn('service worker not registered', err));
}

if (new URLSearchParams(location.search).get('test') === '1') {
  window.__actions = [];
  document.addEventListener('ps-action', (e) => window.__actions.push(e.detail));
  window.__ps = {
    get doc() { return session.doc; },
    get history() { return session.history; },
    view, settings, state, sound, store, autosave, onboarding, home, input,
    get tool() { return state.toolId; },
    setTool, setColor, openProject, goHome, newProject, doBackup, doRestore, gotoFrame, animLib,
    preview: preview.state,
  };
}
