import { createDoc } from './core/doc.js';
import { History } from './core/history.js';
import { loadGamePalette, hexToColor } from './core/palette.js';
import { TOOLS, selectionApi } from './core/tools.js';
import { CanvasView } from './ui/canvas-view.js';
import { attachInput, commitPending } from './ui/input.js';
import { TH } from './ui/strings-th.js';

const state = { toolId: 'pen', color: 0xff000000, mirror: false, filled: false };
const settings = { fingerDraw: false, stabilizer: 2 };

const doc = createDoc({ w: 32, h: 32, name: TH.newDocName });
const history = new History();
const view = new CanvasView(document.getElementById('canvas'), document.getElementById('workspace'));
view.setDoc(doc);

const emit = (name) => document.dispatchEvent(new CustomEvent('ps-action', { detail: name }));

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

attachInput({
  workspaceEl: document.getElementById('workspace'),
  view,
  getCtx,
  getTool: () => TOOLS[state.toolId],
  history,
  settings,
  onAction(name) {
    if (name.startsWith('tool:')) setTool(name.slice(5));
    else if (name === 'mirror') setMirror(!state.mirror);
    else emit(name); // setTool/setMirror already emit their own event
  },
});

try {
  const pal = await loadGamePalette();
  state.color = hexToColor(pal.colors[0]);
} catch (err) {
  console.error('palette load failed', err);
}

if (new URLSearchParams(location.search).get('test') === '1') {
  window.__actions = [];
  document.addEventListener('ps-action', (e) => window.__actions.push(e.detail));
  window.__ps = {
    doc, history, view, settings, state,
    get tool() { return state.toolId; },
    setTool, setColor,
  };
}
