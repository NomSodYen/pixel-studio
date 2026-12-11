// Input wiring: PointerEvents / wheel / keyboard -> GestureMachine -> tools and view.
import { GestureMachine } from '../core/gestures.js';
import { Stabilizer } from '../core/stabilizer.js';
import { selectionApi, installSelectionGuard } from '../core/tools.js';

const TOOL_KEYS = { b: 'pen', e: 'eraser', g: 'fill', i: 'picker', l: 'line', r: 'rect', o: 'ellipse', m: 'select' };
const FREEHAND = new Set(['pen', 'eraser']); // only these get the stabilizer (shapes need exact corners)

// Fold any floating selection back into the layer (one undo step). Call before a tool
// switch, an active-layer switch, and save/export.
export function commitPending(getCtx) {
  selectionApi.commitSelection(getCtx());
}

export function attachInput({ workspaceEl, view, getCtx, getTool, history, onAction, settings }) {
  const gm = new GestureMachine({ fingerDraw: !!settings.fingerDraw });
  const stab = new Stabilizer(settings.stabilizer ?? 2);
  const notify = (name) => { if (onAction) onAction(name); };
  installSelectionGuard(history, getCtx);

  let stroke = null; // { tool, last: [px,py] | null, freehand }
  let pinchStartZoom = 1;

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
    const doc = getCtx().doc;
    if (kind === 'undo') history.undo(doc); else history.redo(doc);
    syncView();
    notify(kind);
  }

  function apply(a) {
    const ctx = getCtx();
    switch (a.kind) {
      case 'stroke-start': {
        const tool = getTool();
        stab.alpha = 1 / (1 + (settings.stabilizer ?? 2));
        stab.reset();
        const freehand = FREEHAND.has(tool.id);
        const [sx, sy] = freehand ? stab.push(a.x, a.y) : [a.x, a.y];
        const p = toPixel(sx, sy);
        const res = tool.down(ctx, p[0], p[1]);
        if (res && res.blocked) {
          stroke = null;
          notify('blocked:' + res.blocked);
        } else {
          stroke = { tool, last: p, freehand };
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
        s.tool.up(ctx, s.last[0], s.last[1]);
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
    try { workspaceEl.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    feed(type, e);
  };
  workspaceEl.addEventListener('pointerup', end('up'));
  workspaceEl.addEventListener('pointercancel', end('cancel'));

  workspaceEl.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = rectOf();
    const dir = e.deltaY < 0 ? 1 : e.deltaY > 0 ? -1 : 0;
    if (dir) view.zoomAt(view.view.zoom + dir, e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });

  // iOS pinch/double-tap/context menu must not hijack the editor
  for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
    workspaceEl.addEventListener(type, (e) => e.preventDefault());
  }
  for (const type of ['dblclick', 'contextmenu']) {
    document.addEventListener(type, (e) => e.preventDefault());
  }

  const typing = (e) => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName) || e.target?.isContentEditable;

  window.addEventListener('keydown', (e) => {
    if (typing(e)) return;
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
    else if (key === '+' || key === '=') view.zoomAt(view.view.zoom + 1, cx, cy);
    else if (key === '-' || key === '_') view.zoomAt(view.view.zoom - 1, cx, cy);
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

  return { gm, syncView };
}
