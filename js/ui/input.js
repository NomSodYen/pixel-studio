// Input wiring: PointerEvents / wheel / keyboard -> GestureMachine -> tools and view.
import { GestureMachine } from '../core/gestures.js';
import { Stabilizer } from '../core/stabilizer.js';
import { selectionApi } from '../core/tools.js';

const TOOL_KEYS = { b: 'pen', e: 'eraser', g: 'fill', i: 'picker', l: 'line', r: 'rect', o: 'ellipse', m: 'select' };
const FREEHAND = new Set(['pen', 'eraser']); // only these get the stabilizer (shapes need exact corners)

// Fold any floating selection back into the layer (one undo step). Call before a tool
// switch, an active-layer switch, and save/export.
export function commitPending(getCtx) {
  selectionApi.commitSelection(getCtx());
}

const clampZoom = (z) => Math.min(64, Math.max(1, z));
export const zoomIn = (z) => clampZoom(Math.max(z + 1, Math.round(z * 1.25)));
export const zoomOut = (z) => clampZoom(Math.min(z - 1, Math.round(z / 1.25)));
const WHEEL_STEP = 80; // normalized wheel units per zoom step

// getHistory(): the CURRENT project's history (a new one is made per opened project; the caller
// installs the selection guard on it). isActive(): false while the home screen is showing.
// isBlocked(): true while a modal / onboarding card is up (keyboard shortcuts must do nothing then).
export function attachInput({ workspaceEl, view, getCtx, getTool, getHistory, onAction, settings, isActive = () => true, isBlocked = () => false }) {
  const gm = new GestureMachine({ fingerDraw: !!settings.fingerDraw });
  const stab = new Stabilizer(settings.stabilizer ?? 2);
  const notify = (name) => { if (onAction) onAction(name); };

  let stroke = null; // { tool, last: [px,py] | null, freehand }
  let pinchStartZoom = 1;
  let curEvent = { id: null, type: 'mouse' }; // the pointer event being fed right now
  let wheelAcc = 0;
  let lastWheelT = 0;

  const syncView = () => {
    view.selection = selectionApi.getSelection();
    view.markDirty();
  };

  const rectOf = () => workspaceEl.getBoundingClientRect();

  // x,y relative to the workspace -> canvas pixel (after optional stabilizing)
  const toPixel = (x, y) => {
    const r = rectOf();
    return view.screenToPixel(x + r.left, y + r.top).map(Math.floor);
  };

  function undoRedo(kind) {
    if (stroke || !isActive()) return; // never rewrite history under an active stroke
    const doc = getCtx().doc;
    const history = getHistory();
    if (kind === 'undo') history.undo(doc); else history.redo(doc);
    syncView();
    notify(kind);
  }

  // Abandon the stroke in progress (tool switch mid-drag, tab hidden, project change).
  function cancelStroke() {
    if (!stroke) return;
    const s = stroke;
    stroke = null;
    s.tool.cancel(getCtx());
    syncView();
  }

  // Forget every tracked finger/pen/mouse: a lost pointerup must never leave the machine stuck.
  function resetGestures() {
    for (const a of gm.reset()) apply(a);
  }

  function apply(a) {
    const ctx = getCtx();
    switch (a.kind) {
      case 'stroke-start': {
        const tool = getTool();
        // mouse is already precise: stabilizer only for pen/finger
        stab.alpha = curEvent.type === 'mouse' ? 1 : 1 / (1 + (settings.stabilizer ?? 2));
        stab.reset();
        const freehand = FREEHAND.has(tool.id);
        const [sx, sy] = freehand ? stab.push(a.x, a.y) : [a.x, a.y];
        const p = toPixel(sx, sy);
        const res = tool.down(ctx, p[0], p[1]);
        if (res && res.blocked) {
          stroke = null;
          notify('blocked:' + res.blocked);
        } else {
          stroke = { tool, last: p, freehand, pid: curEvent.id };
        }
        syncView();
        break;
      }
      case 'stroke-move': {
        if (!stroke) break;
        const [sx, sy] = stroke.freehand ? stab.push(a.x, a.y) : [a.x, a.y];
        const p = toPixel(sx, sy);
        if (p[0] === stroke.last[0] && p[1] === stroke.last[1]) break;
        stroke.last = p;
        stroke.tool.move(ctx, p[0], p[1]);
        syncView();
        break;
      }
      case 'stroke-end': {
        if (!stroke) break;
        const s = stroke;
        stroke = null;
        // freehand: finish at the RAW lift point, not the lagging stabilized one
        const end = s.freehand ? toPixel(a.x, a.y) : s.last;
        s.tool.up(ctx, end[0], end[1]);
        syncView();
        break;
      }
      case 'stroke-cancel': {
        if (!stroke) break;
        const s = stroke;
        stroke = null;
        s.tool.cancel(ctx);
        syncView();
        break;
      }
      case 'pan':
        view.panBy(a.dx, a.dy);
        break;
      case 'pinch':
        if (a.reset) {
          view.zoomAt(pinchStartZoom, a.cx, a.cy);
        } else {
          if (a.begin) pinchStartZoom = view.view.zoom;
          view.zoomAt(Math.round(pinchStartZoom * a.scale), a.cx, a.cy);
          view.panBy(a.dx, a.dy);
        }
        break;
      case 'undo':
      case 'redo':
        undoRedo(a.kind);
        break;
    }
  }

  function feed(type, e) {
    gm.fingerDraw = !!settings.fingerDraw;
    const r = rectOf();
    const ev = { type, id: e.pointerId, pointerType: e.pointerType || 'mouse', x: e.clientX - r.left, y: e.clientY - r.top, button: e.button, t: e.timeStamp };
    curEvent = { id: ev.id, type: ev.pointerType };
    for (const a of gm.handle(ev)) apply(a);
  }

  workspaceEl.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    try { workspaceEl.setPointerCapture(e.pointerId); } catch { /* synthetic events have no real pointer */ }
    feed('down', e);
  });
  workspaceEl.addEventListener('pointermove', (e) => {
    const list = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    if (list.length > 1) for (const c of list) feed('move', c);
    else feed('move', e);
  });
  const end = (type) => (e) => {
    feed(type, e);
    try { workspaceEl.releasePointerCapture(e.pointerId); } catch { /* already released */ }
  };
  workspaceEl.addEventListener('pointerup', end('up'));
  workspaceEl.addEventListener('pointercancel', end('cancel'));
  // pen left the window / capture stolen: the pointerup never comes, so cancel the stroke
  // (also covers a locked/hidden layer, where there is no stroke object but the machine still tracks the pen)
  workspaceEl.addEventListener('lostpointercapture', (e) => {
    const id = e.pointerId;
    if ((stroke && stroke.pid === id) || id === gm.penId || (gm.mouse && gm.mouse.id === id) || gm.touches.has(id) || gm.ignored.has(id)) {
      feed('cancel', e);
    }
  });
  // coming back from another app / tab: any pointer we still "hold" lost its up while we were away
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resetGestures();
  });

  workspaceEl.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = rectOf();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 800 : 1;
    const d = -e.deltaY * unit;
    if (e.timeStamp - lastWheelT > 300 || Math.sign(d) !== Math.sign(wheelAcc)) wheelAcc = 0; // new gesture
    lastWheelT = e.timeStamp;
    wheelAcc += d;
    while (Math.abs(wheelAcc) >= WHEEL_STEP) {
      const z = view.view.zoom;
      view.zoomAt(wheelAcc > 0 ? zoomIn(z) : zoomOut(z), e.clientX - r.left, e.clientY - r.top);
      wheelAcc -= Math.sign(wheelAcc) * WHEEL_STEP;
    }
  }, { passive: false });

  // The page itself must never zoom: iOS pinch / double-tap / context menu are blocked everywhere.
  for (const type of ['gesturestart', 'gesturechange', 'gestureend', 'dblclick', 'contextmenu']) {
    document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
  }

  const typing = (e) => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName) || e.target?.isContentEditable;

  window.addEventListener('keydown', (e) => {
    if (typing(e) || !isActive() || isBlocked()) return;
    const key = e.key;
    const mod = e.ctrlKey || e.metaKey;
    if (key === ' ') {
      e.preventDefault();
      gm.spaceHeld = true;
      return;
    }
    if (mod) {
      const k = key.toLowerCase();
      if (k === 'z') { e.preventDefault(); undoRedo(e.shiftKey ? 'redo' : 'undo'); }
      else if (k === 'y') { e.preventDefault(); undoRedo('redo'); }
      return;
    }
    if (e.altKey) return;
    const cx = view.cssW / 2, cy = view.cssH / 2;
    const lower = key.toLowerCase();
    if (TOOL_KEYS[lower]) notify('tool:' + TOOL_KEYS[lower]);
    else if (lower === 'h') notify('mirror');
    else if (key === '+' || key === '=') view.zoomAt(zoomIn(view.view.zoom), cx, cy);
    else if (key === '-' || key === '_') view.zoomAt(zoomOut(view.view.zoom), cx, cy);
    else if (key === '0') view.fit();
    else if (key === 'Delete' || key === 'Backspace') {
      const res = selectionApi.deleteSelection(getCtx());
      if (res && res.blocked) notify('blocked:' + res.blocked);
      syncView();
    } else if (key === 'Enter') {
      selectionApi.commitSelection(getCtx());
      syncView();
    } else if (key === 'Escape') {
      if (selectionApi.isFloating()) selectionApi.cancelFloat(getCtx());
      else selectionApi.clearSelection(getCtx());
      syncView();
    }
  });
  window.addEventListener('keyup', (e) => { if (e.key === ' ') gm.spaceHeld = false; });
  window.addEventListener('blur', () => { gm.spaceHeld = false; });

  return { gm, syncView, undoRedo, cancelStroke, resetGestures };
}
