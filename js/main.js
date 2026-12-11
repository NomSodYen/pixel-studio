import { createDoc } from './core/doc.js';
import { History } from './core/history.js';
import { loadGamePalette, hexToColor } from './core/palette.js';
import { TOOLS, selectionApi } from './core/tools.js';
import { CanvasView } from './ui/canvas-view.js';
import { attachInput, commitPending } from './ui/input.js';
import { TH } from './ui/strings-th.js';
import { toast } from './ui/feedback.js';
import { mountToolbar } from './ui/toolbar.js';
import { mountPalette } from './ui/palette-panel.js';
import { mountLayers } from './ui/layers-panel.js';
import { mountTopbar } from './ui/topbar.js';
import { mountMenu, loadSettings } from './ui/menu.js';

const state = { toolId: 'pen', color: 0xff000000, mirror: false, filled: false };
const settings = loadSettings();

const doc = createDoc({ w: 32, h: 32, name: TH.newDocName });
const history = new History();
const view = new CanvasView(document.getElementById('canvas'), document.getElementById('workspace'));
view.setDoc(doc);

const emit = (name) => document.dispatchEvent(new CustomEvent('ps-action', { detail: name }));

function applySettings() {
  view.showGrid = !!settings.pixelGrid;
  view.tileGrid = settings.tileGrid || 0;
  view.redraw();
}
applySettings();

// Any history change (stroke, undo, layer op) repaints the canvas and refreshes the chrome.
history.onChange = () => {
  view.markDirty();
  emit('history');
};

// Tools get a fresh context each call so they always see the current color/mirror/doc.
const getCtx = () => ({
  doc,
  history,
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

const input = attachInput({
  workspaceEl: document.getElementById('workspace'),
  view,
  getCtx,
  getTool: () => TOOLS[state.toolId],
  history,
  settings,
  onAction(name) {
    if (name.startsWith('tool:')) setTool(name.slice(5));
    else if (name === 'mirror') setMirror(!state.mirror);
    else {
      if (name === 'blocked:locked') toast(TH.blocked.locked, 'warn');
      else if (name === 'blocked:hidden') toast(TH.blocked.hidden, 'warn');
      emit(name); // setTool/setMirror already emit their own event
    }
  },
});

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
  view.setInset(right, bottom);
}
window.addEventListener('resize', relayout);
const menu = mountMenu({ settings, applySettings, help: () => { toast(TH.menu.helpSoon); emit('help'); } });
const chrome = {
  doc, history, view, state, settings,
  setTool, setColor, setMirror,
  commitPending: () => commitPending(getCtx),
  emitAction: emit,
  undo: () => input.undoRedo('undo'),
  redo: () => input.undoRedo('redo'),
  goHome: () => toast(TH.top.homeSoon),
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
// registered after the layers panel so the drawer has re-rendered before we measure it
document.addEventListener('ps-action', (e) => {
  if (e.detail === 'layers-toggle' || e.detail === 'history' || e.detail === 'layer') relayout();
});

let pal = { colors: ['#000000', '#ffffff'], ramps: [] };
try {
  pal = await loadGamePalette();
  state.color = hexToColor(pal.colors[0]);
} catch (err) {
  console.error('palette load failed', err);
}
mountPalette(document.getElementById('bottombar'), chrome, pal);

if (new URLSearchParams(location.search).get('test') === '1') {
  window.__actions = [];
  document.addEventListener('ps-action', (e) => window.__actions.push(e.detail));
  window.__ps = {
    doc, history, view, settings, state,
    get tool() { return state.toolId; },
    setTool, setColor,
  };
}
